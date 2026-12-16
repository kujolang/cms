import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openMemberships, MembershipError, permits, positive } from "./memberships.mjs";
import { fetchJson, origin } from "./http.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 64 * 1024;
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new MembershipError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new MembershipError(413, "Request exceeds 64 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new MembershipError(413, "Request exceeds 64 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new MembershipError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new MembershipError(400, "Unsupported membership fields.");
  }
  return data;
}

function pageFilters(searchParams, allowed) {
  const filters = Object.fromEntries(searchParams);
  const offset = filters.offset ?? "0";
  if (searchParams.size !== Object.keys(filters).length || !/^\d{1,6}$/u.test(offset) ||
      Object.keys(filters).some(key => key !== "offset" && !allowed.includes(key))) {
    throw new MembershipError(400, "Invalid page filters.");
  }
  return { ...filters, offset: Number(offset) };
}

export function createMembershipServer({
  cmsOrigin, statusBearer, subscriptionsBearer, subscriptionTiers = [], databasePath = ".data/memberships.sqlite", now,
} = {}) {
  const base = origin(cmsOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32) throw new Error("Set a dedicated membership status bearer.");
  if (subscriptionsBearer !== undefined && (typeof subscriptionsBearer !== "string" || subscriptionsBearer.length < 32 ||
      subscriptionsBearer === statusBearer || !Array.isArray(subscriptionTiers) || subscriptionTiers.length === 0)) {
    throw new Error("Use a distinct subscription bearer and explicit tier allowlist.");
  }
  const status = digest("Bearer " + statusBearer);
  const subscription = subscriptionsBearer ? digest("Bearer " + subscriptionsBearer) : null;
  const store = openMemberships({ path: databasePath, now, subscriptionTiers: subscription ? subscriptionTiers : [] });

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024, cache: "no-store",
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new MembershipError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }

  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((item) => item.status === "active" && item.manifest?.key === "memberships")) {
      throw new MembershipError(404, "Memberships is inactive.");
    }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new MembershipError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      if (method === "GET" && pathname === "/v1/tiers") {
        await active();
        return send(response, 200, { tiers: store.publicTiers() });
      }
      const bearer = request.headers.authorization ?? "";
      if (request.headers.origin) throw new MembershipError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(bearer), status)) throw new MembershipError(401, "The status bearer is required.");
        return send(response, 200, store.stats());
      }
      const sync = /^\/v1\/integrations\/subscriptions\/([a-z0-9_-]{2,128})$/iu.exec(pathname);
      if (method === "PUT" && sync) {
        if (!subscription || !timingSafeEqual(digest(bearer), subscription)) throw new MembershipError(401, "A subscription integration bearer is required.");
        await active();
        return send(response, 200, store.syncSubscription(sync[1],
          await read(request, ["subject", "tier", "active_until", "revision"])));
      }
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(bearer)?.[1];
      if (!token) throw new MembershipError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", token);
      const actor = identity.user;
      if (!identity.authenticated || !positive(actor?.id) || actor.status !== "active") {
        throw new MembershipError(401, "The CMS session is inactive.");
      }
      if (method === "GET" && pathname === "/v1/account") {
        await active();
        return send(response, 200, store.account(actor));
      }
      if (method === "GET" && pathname === "/v1/resources") {
        await active();
        return send(response, 200, { resources: store.listResources(actor) });
      }
      const resource = /^\/v1\/resources\/([a-z][a-z0-9_-]{0,63})$/u.exec(pathname);
      if (method === "GET" && resource) {
        await active();
        return send(response, 200, store.readResource(actor, resource[1]));
      }
      if (method === "GET" && pathname === "/v1/admin/tiers") return send(response, 200, { tiers: store.tiers(actor) });
      if (method === "POST" && pathname === "/v1/admin/tiers") return send(response, 200, store.setTier(actor,
        await read(request, ["key", "name", "description", "rank", "active", "expected_version"])));
      if (method === "GET" && pathname === "/v1/admin/grants") {
        const { subject, offset } = pageFilters(searchParams, ["subject"]);
        if (!/^\d{1,16}$/u.test(subject ?? "")) throw new MembershipError(400, "A valid CMS user ID is required.");
        return send(response, 200, { grants: store.grants(actor, Number(subject), offset) });
      }
      if (method === "POST" && pathname === "/v1/admin/grants") {
        if (!permits(actor, "memberships.manage")) throw new MembershipError(403, "Membership manager permission is required.");
        const input = await read(request, ["subject", "tier", "starts_at", "expires_at", "request_id"]);
        if (!positive(input.subject)) throw new MembershipError(400, "A valid CMS user ID is required.");
        const user = await cms("/v1/users/" + input.subject, token);
        if (user.status !== "active") throw new MembershipError(400, "An active CMS user is required.");
        const result = store.grant(actor, input);
        return send(response, result.reused ? 200 : 201, result);
      }
      const revocation = /^\/v1\/admin\/grants\/([a-f0-9-]{36})\/revoke$/u.exec(pathname);
      if (method === "POST" && revocation) return send(response, 200,
        store.revoke(actor, revocation[1], await read(request, ["expected_version"])));
      if (method === "POST" && pathname === "/v1/admin/resources") return send(response, 200, store.setResource(actor,
        await read(request, ["key", "title", "summary", "body", "rule", "active", "expected_version"])));
      if (method === "GET" && pathname === "/v1/admin/resources") {
        const params = pageFilters(searchParams, ["active", "mode", "tier", "maximum_rank", "q"]);
        if ((params.active !== undefined && !["true", "false"].includes(params.active)) ||
            (params.maximum_rank !== undefined && !/^(0|[1-9][0-9]{0,3})$/u.test(params.maximum_rank))) {
          throw new MembershipError(400, "Invalid resource filters.");
        }
        const { offset, active, maximum_rank, ...filters } = params;
        return send(response, 200, store.manageResources(actor, offset, { ...filters,
          ...(active !== undefined && { active: active === "true" }),
          ...(maximum_rank !== undefined && { maximum_rank: Number(maximum_rank) }),
        }));
      }
      const access = /^\/v1\/admin\/resources\/([a-z][a-z0-9_-]{0,63})\/access$/u.exec(pathname);
      if (method === "GET" && access) {
        if (!permits(actor,"memberships.manage")) throw new MembershipError(403,"Membership manager permission is required.");
        const value = searchParams.get("subject");
        if (searchParams.size !== 1 || !/^[1-9][0-9]{0,15}$/u.test(value ?? "") || !positive(Number(value))) {
          throw new MembershipError(400,"Select one CMS account.");
        }
        await active();
        const profile = await cms("/v1/users/" + value,token);
        if (profile.status !== "active") return send(response,200,{allowed:false,reason:"inactive_account",resource:access[1]});
        return send(response,200,store.explainAccess(actor,Number(value),access[1]));
      }
      const adminResource = /^\/v1\/admin\/resources\/([a-z][a-z0-9_-]{0,63})$/u.exec(pathname);
      if (method === "GET" && adminResource) return send(response, 200, store.inspectResource(actor, adminResource[1]));
      if (method === "GET" && pathname === "/v1/admin/audit") return send(response, 200,
        { events: store.audit(actor, pageFilters(searchParams, []).offset) });
      return send(response, 404, { error: "Unknown membership operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof MembershipError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Memberships could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createMembershipServer({
    cmsOrigin: process.env.MEMBERSHIPS_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    statusBearer: process.env.MEMBERSHIPS_STATUS_BEARER,
    subscriptionsBearer: process.env.MEMBERSHIPS_SUBSCRIPTIONS_BEARER || undefined,
    subscriptionTiers: process.env.MEMBERSHIPS_SUBSCRIPTION_TIERS?.split(",").map((tier) => tier.trim()).filter(Boolean),
    databasePath: process.env.MEMBERSHIPS_DATABASE_PATH,
  });
  const host = process.env.MEMBERSHIPS_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.MEMBERSHIPS_PORT ?? 4331), host, () => console.log("Memberships listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
