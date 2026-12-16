import { open } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { bearer, parse, planBook, readBytes, shape, SubscriptionError } from "./contracts.mjs";
import { stripeBilling } from "./provider.mjs";
import { billingService, membershipsBridge } from "./service.mjs";
import { subscriptionStore } from "./store.mjs";

const hash = (value) => createHash("sha256").update(value).digest();
const returnPage = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Subscription checkout</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style><main><h1>Test checkout closed</h1><p>Your subscription and membership access update after verified Stripe test-mode payment.</p></main></html>';

function send(response, status, body, html = false) {
  const bytes = Buffer.from(html ? body : JSON.stringify(body));
  response.writeHead(status, {
    "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    "content-length": bytes.length, "cache-control": "no-store", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'sha256-lynkxtYW0IIyELEyekKma51Onq/dM66BwWz/+qkyDGs='; base-uri 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer", ...(status === 413 && { connection: "close" }),
    ...(status === 401 && { "www-authenticate": "Bearer" }),
  }).end(bytes);
}
async function payload(request, limit) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new SubscriptionError("Send application/json.", 415);
  }
  if (Number(request.headers["content-length"]) > limit) throw new SubscriptionError("Request exceeds its byte limit.", 413);
  return readBytes(request.iterator({ destroyOnReturn: false }), limit);
}
async function json(request, fields) {
  const body = parse(await payload(request, 8192));
  shape(body, fields);
  return body;
}

export function createSubscriptionsServer({
  databasePath, siteUrl, plans, stripeKey, webhookSecret, adminBearer, membershipsOrigin, membershipsBearer,
  stripeFetch = fetch, membershipsFetch = fetch, now = Date.now,
}) {
  if (typeof adminBearer !== "string" || typeof membershipsBearer !== "string" || !bearer.test(adminBearer) ||
      !bearer.test(membershipsBearer) || adminBearer === membershipsBearer) {
    throw new Error("Configure distinct operator and Memberships integration credentials.");
  }
  const book = planBook(plans);
  const provider = stripeBilling({ stripeKey, webhookSecret, siteUrl, fetchImpl: stripeFetch, book });
  const membership = membershipsBridge({ site: membershipsOrigin, key: membershipsBearer, fetchImpl: membershipsFetch });
  const store = subscriptionStore(databasePath);
  const billing = billingService({ book, store, provider, membership, now });
  const admin = hash("Bearer " + adminBearer);

  async function handle(request, response) {
    const target = request.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\") || target.length > 2048) {
      throw new SubscriptionError("Invalid request path.");
    }
    const { pathname, searchParams } = new URL(target, "http://127.0.0.1");
    const { method } = request;
    if (method === "GET" && pathname === "/health") {
      store.summary();
      return send(response, 200, { ready: true, provider: "stripe", mode: "test" });
    }
    if (method === "GET" && pathname === "/checkout/return") return send(response, 200, returnPage, true);
    if (method === "POST" && pathname === "/webhooks/stripe") {
      return send(response, 200, await billing.webhook(await payload(request, 128 * 1024), request.headers["stripe-signature"]));
    }
    if (!pathname.startsWith("/v1/admin/")) throw new SubscriptionError("Route not found.", 404);
    if (request.headers.origin || !timingSafeEqual(hash(request.headers.authorization ?? ""), admin)) {
      throw new SubscriptionError("Trusted operator credentials required.", 401);
    }
    if (method === "GET" && pathname === "/v1/admin/summary") return send(response, 200, store.summary());
    if (method === "GET" && pathname === "/v1/admin/pending-entitlements") {
      const params = Object.fromEntries(searchParams);
      const { offset = "0", plan = null, state = null, action = null, order = "created" } = params;
      const before = params.before === undefined ? null : Date.parse(params.before);
      if (searchParams.size !== Object.keys(params).length ||
          Object.keys(params).some(key => !["offset", "plan", "state", "action", "order", "before"].includes(key)) ||
          !/^(0|[1-9][0-9]{0,14})$/u.test(offset) || (plan !== null && !/^[a-z0-9_-]{1,64}$/u.test(plan)) ||
          (state !== null && !/^[a-z][a-z_]{0,39}$/u.test(state)) ||
          (action !== null && !["grant", "revoke"].includes(action)) || !["created", "expiring"].includes(order) ||
          (before !== null && (!Number.isFinite(before) || new Date(before).toISOString() !== params.before))) {
        throw new SubscriptionError("Invalid pending entitlement filters.");
      }
      const rows = store.pendingDelivery({ offset: Number(offset), plan, state, before, byExpiry: order === "expiring",
        revocation: action === null ? null : Number(action === "revoke") });
      const items = rows.slice(0, 25).map(({ active_until, ...row }) => ({
        ...row, active_until: active_until === null ? null : new Date(active_until).toISOString(),
      }));
      return send(response, 200, { items, next_offset: rows.length === 26 ? Number(offset) + 25 : null });
    }
    if (method === "POST" && pathname === "/v1/admin/checkout") {
      return send(response, 200, await billing.start(await json(request, ["subject", "plan", "request_id"])));
    }
    const enrollment = /^\/v1\/admin\/enrollments\/([0-9a-f-]{36})(\/checkout)?$/u.exec(pathname);
    if (enrollment && method === "GET" && !enrollment[2]) {
      return send(response, 200, billing.enrollment(enrollment[1]));
    }
    if (enrollment && method === "POST" && enrollment[2]) {
      return send(response, 200, await billing.enroll(enrollment[1], await json(request, ["subject", "plan", "generation"])));
    }
    const route = /^\/v1\/admin\/subscriptions\/([0-9a-f-]{36})(?:\/(cancel|change-plan|reconcile))?$/.exec(pathname);
    if (route) {
      const [, id, action] = route;
      if (method === "GET" && !action) return send(response, 200, billing.read(id));
      if (method === "POST" && action === "reconcile") {
        await json(request, []);
        return send(response, 200, await billing.reconcile(id));
      }
      if (method === "POST" && action === "cancel") {
        return send(response, 200, await billing.mutate(id, "cancel", await json(request, ["request_id"])));
      }
      if (method === "POST" && action === "change-plan") {
        return send(response, 200, await billing.mutate(id, "change", await json(request, ["request_id", "plan"])));
      }
    }
    throw new SubscriptionError("Route not found.", 404);
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
    void handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      const known = error instanceof SubscriptionError;
      send(response, known ? error.status : 500, { error: known ? error.message : "Subscription request failed." });
    });
  });
  server.maxConnections = 128;
  let closing;
  return { server, close: () => closing ??= new Promise((done) => server.close(done)).then(() => store.close()) };
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length;
      if (size > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createSubscriptionsServer({
    databasePath: process.env.SUBSCRIPTIONS_DB_PATH ?? ".data/subscriptions.sqlite",
    siteUrl: process.env.SUBSCRIPTIONS_SITE_URL ?? "http://127.0.0.1:4354",
    plans: await loadConfiguration(process.env.SUBSCRIPTIONS_PLANS_FILE ?? "fixtures/plans.json"),
    stripeKey: process.env.STRIPE_SECRET_KEY, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    adminBearer: process.env.SUBSCRIPTIONS_ADMIN_BEARER, membershipsOrigin: process.env.SUBSCRIPTIONS_MEMBERSHIPS_ORIGIN,
    membershipsBearer: process.env.SUBSCRIPTIONS_MEMBERSHIPS_BEARER,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.SUBSCRIPTIONS_PORT ?? 4354), process.env.SUBSCRIPTIONS_HOST ?? "127.0.0.1", () => {
    console.log("Stripe test-mode Subscriptions is listening on port " + app.server.address().port);
  });
}
