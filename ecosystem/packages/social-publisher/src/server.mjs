import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { cmsAuth, cmsDeliveryGate } from "./cms.mjs";
import { hash, json, readBytes, safeBearer, shape, SocialError, uuid } from "./contracts.mjs";
import { mastodonProvider } from "./provider.mjs";
import { blueskyProvider } from "./bluesky.mjs";
import { socialService } from "./service.mjs";
import { socialStore } from "./store.mjs";

function reply(response, status, body) {
  const bytes = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8", "content-length": bytes.length,
    "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    ...(status === 413 && { connection: "close" }), ...(status === 401 && { "www-authenticate": "Bearer" }),
  }).end(bytes);
}
async function payload(request) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new SocialError(415, "Send application/json.");
  if (Number(request.headers["content-length"]) > 8192) throw new SocialError(413, "Request exceeds its byte limit.");
  return json(await readBytes(request.iterator({ destroyOnReturn: false }), 8192));
}

export function createSocialPublisher({
  databasePath, cmsOrigin, statusBearer, providerConfig, enableDelivery = false, autoProcess = true,
  providerFetch = fetch, cmsFetch = fetch, now = Date.now,
}) {
  if (typeof statusBearer !== "string" || !safeBearer.test(statusBearer) ||
      [providerConfig?.token, providerConfig?.appPassword].includes(statusBearer)) {
    throw new Error("Configure a separate private status credential.");
  }
  const type = providerConfig?.type ?? "mastodon";
  if (type !== "mastodon" && type !== "bluesky") throw new Error("Configure Mastodon or Bluesky as the provider.");
  const provider = (type === "bluesky" ? blueskyProvider : mastodonProvider)({ ...providerConfig, fetchImpl: providerFetch });
  const authenticate = cmsAuth(cmsOrigin, cmsFetch);
  const store = socialStore(databasePath, now);
  const social = socialService({ store, provider, now, enabled: enableDelivery, assertActive: cmsDeliveryGate(cmsOrigin, cmsFetch) });
  const summaryHash = hash("Bearer " + statusBearer);

  async function handle(request, response) {
    const target = request.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\") || target.length > 1024) {
      throw new SocialError(400, "Invalid request path.");
    }
    const { pathname, searchParams } = new URL(target, "http://127.0.0.1");
    const { method } = request;
    if (method === "GET" && pathname === "/health") {
      store.summary();
      return reply(response, 200, { ready: true });
    }
    if (request.headers.origin) throw new SocialError(401, "Use a trusted CMS server or operator CLI.");
    const authorization = request.headers.authorization ?? "";
    if (method === "GET" && pathname === "/v1/status") {
      if (!timingSafeEqual(hash(authorization), summaryHash)) throw new SocialError(401, "The private status bearer is required.");
      return reply(response, 200, store.summary());
    }
    if (!pathname.startsWith("/v1/admin/")) throw new SocialError(404, "Unknown operation.");
    const session = /^Bearer (cms_session_[0-9a-f]{64})$/.exec(authorization)?.[1];
    if (!session) throw new SocialError(401, "A current CMS operator session is required.");
    const actor = await authenticate(session);
    if (method === "GET" && pathname === "/v1/admin/account") {
      return reply(response, 200, { ...provider.destination, delivery_enabled: enableDelivery });
    }
    if (method === "POST" && pathname === "/v1/admin/process") {
      if (!actor.approve) throw new SocialError(403, "CMS social.approve permission is required.");
      if (!enableDelivery) throw new SocialError(409, "External delivery has not been enabled by the deployment operator.");
      shape(await payload(request), []);
      return reply(response, 200, { processed: await social.process() });
    }
    if (pathname === "/v1/admin/posts") {
      if (method === "POST") {
        const result = social.create(await payload(request), actor);
        return reply(response, result.reused ? 200 : 201, result.post);
      }
      if (method === "GET") {
        const rawOffset = searchParams.get("offset") ?? "0";
        const offset = Number(rawOffset);
        if (!/^\d{1,6}$/u.test(rawOffset) || offset > 100_000 || offset % 25) throw new SocialError(400, "Use an offset in multiples of 25.");
        const state = searchParams.get("state");
        if (searchParams.getAll("state").length > 1 ||
            (state !== null && !["draft", "approved", "retry", "delivering", "delivered", "needs_review", "canceled", "failed"].includes(state))) {
          throw new SocialError(400, "Use one supported post state.");
        }
        const params = Object.fromEntries(searchParams);
        if (searchParams.size !== Object.keys(params).length ||
            Object.keys(params).some(key => !["offset", "state", "visibility", "from", "before", "order"].includes(key))) {
          throw new SocialError(400, "Use each supported post filter at most once.");
        }
        const { visibility = null, order = "recent" } = params;
        const time = value => value === undefined ? null : Date.parse(value);
        const from = time(params.from), before = time(params.before);
        const valid = (value, logical) => value === null || Number.isFinite(value) && new Date(value).toISOString() === logical;
        if ((visibility !== null && !["public", "unlisted", "private"].includes(visibility)) ||
            !["recent", "scheduled"].includes(order) || !valid(from, params.from) || !valid(before, params.before) ||
            (from !== null && before !== null && from >= before)) throw new SocialError(400, "Invalid queue filters.");
        const rows = social.list(actor, offset, { state, visibility, from, before, scheduled: order === "scheduled" });
        const next = rows.length === 26 ? offset + 25 : null;
        return reply(response, 200, { items: rows.slice(0, 25), offset, next_offset: next !== null && next <= 100_000 ? next : null,
          ...(next !== null && next > 100_000 && { truncated: true }) });
      }
    }
    const post = /^\/v1\/admin\/posts\/([a-f0-9-]{36})(?:\/(approve|cancel|verify|reconcile))?$/.exec(pathname);
    if (post && uuid.test(post[1])) {
      const [, id, action] = post;
      if (!action && method === "GET") return reply(response, 200, social.get(id, actor));
      if (!action && method === "PATCH") return reply(response, 200, social.edit(id, await payload(request), actor));
      if (action === "approve" && method === "POST") return reply(response, 200, social.approve(id, await payload(request), actor));
      if (action === "cancel" && method === "POST") return reply(response, 200, social.cancel(id, await payload(request), actor));
      if (action === "verify" && method === "POST") return reply(response, 200, await social.verify(id, await payload(request), actor));
      if (action === "reconcile" && method === "POST") return reply(response, 200, await social.reconcile(id, await payload(request), actor));
    }
    throw new SocialError(404, "Unknown operation.");
  }

  const server = createServer({ requestTimeout: 18_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
    void handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      const known = error instanceof SocialError;
      reply(response, known ? error.status : 503, { error: known ? error.message : "The social publisher request failed." });
    });
  });
  server.maxConnections = 96;
  const worker = enableDelivery && autoProcess ? setInterval(() => void social.process({ onlyDue: true }).catch(() => {}), 1000).unref() : null;
  let closing;
  return { server, close: () => closing ??= (async () => {
    if (worker) clearInterval(worker);
    await new Promise((done) => server.close(done));
    try { await social.pending(); } finally { store.close(); }
  })() };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createSocialPublisher({
    databasePath: process.env.SOCIAL_PUBLISHER_DB_PATH ?? ".data/social-publisher.sqlite",
    cmsOrigin: process.env.SOCIAL_PUBLISHER_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    statusBearer: process.env.SOCIAL_PUBLISHER_STATUS_BEARER, enableDelivery: process.env.SOCIAL_PUBLISHER_ENABLE_DELIVERY === "true",
    providerConfig: {
      type: process.env.SOCIAL_PUBLISHER_PROVIDER_TYPE,
      baseUrl: process.env.SOCIAL_PUBLISHER_PROVIDER_ORIGIN, token: process.env.SOCIAL_PUBLISHER_PROVIDER_TOKEN,
      appPassword: process.env.SOCIAL_PUBLISHER_BLUESKY_APP_PASSWORD,
      account: process.env.SOCIAL_PUBLISHER_PROVIDER_ACCOUNT, accountId: process.env.SOCIAL_PUBLISHER_PROVIDER_ACCOUNT_ID,
      fixture: process.env.SOCIAL_PUBLISHER_FIXTURE === "true",
    },
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.SOCIAL_PUBLISHER_PORT ?? 4359), process.env.SOCIAL_PUBLISHER_HOST ?? "127.0.0.1", () => {
    console.log("Social Publisher listening on port " + app.server.address().port);
  });
}
