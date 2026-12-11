import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openCommunity, CommunityError, permits } from "./community.mjs";
import { fetchJson, origin } from "./http.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 32 * 1024;
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new CommunityError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new CommunityError(413, "Request exceeds 32 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new CommunityError(413, "Request exceeds 32 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new CommunityError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new CommunityError(400, "Unsupported community fields.");
  }
  return data;
}

function pageFilters(searchParams, allowed) {
  const filters = Object.fromEntries(searchParams);
  const offset = filters.offset ?? "0";
  if (searchParams.size !== Object.keys(filters).length || !/^\d{1,6}$/u.test(offset) ||
      Object.keys(filters).some(key => key !== "offset" && !allowed.includes(key))) {
    throw new CommunityError(400, "Invalid page filters.");
  }
  return { ...filters, offset: Number(offset) };
}

export function createCommunityServer({
  cmsOrigin, membershipsOrigin, statusBearer, databasePath = ".data/community.sqlite", now,
} = {}) {
  const base = origin(cmsOrigin);
  const membership = origin(membershipsOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32) throw new Error("Set a dedicated community status bearer.");
  const status = digest("Bearer " + statusBearer);
  const store = openCommunity({ path: databasePath, now });

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024, cache: "no-store",
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new CommunityError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }

  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((item) => item.status === "active" && item.manifest?.key === "community")) {
      throw new CommunityError(404, "Community is inactive.");
    }
  }

  async function tiers(session) {
    const reply = await fetchJson(membership + "/v1/account", { maxBytes: 256 * 1024, cache: "no-store",
      headers: { authorization: "Bearer " + session } });
    if ([401, 403, 404].includes(reply.status)) throw new CommunityError(403, "An active membership is required.");
    const claimed = reply.data?.tiers;
    if (reply.status !== 200 || !Array.isArray(claimed) || claimed.length > 100 ||
        claimed.some((entry) => typeof entry?.key !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/u.test(entry.key))) {
      throw new CommunityError(503, "Membership could not be verified.");
    }
    if (!claimed.length) throw new CommunityError(403, "An active membership is required.");
    return claimed.map((item) => item.key);
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new CommunityError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const bearer = request.headers.authorization ?? "";
      if (request.headers.origin) throw new CommunityError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(bearer), status)) throw new CommunityError(401, "The status bearer is required.");
        return send(response, 200, store.stats());
      }
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(bearer)?.[1];
      if (!session) throw new CommunityError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", session);
      const actor = identity.user;
      if (!identity.authenticated || !Number.isSafeInteger(actor?.id) || actor.id <= 0 || actor.status !== "active") {
        throw new CommunityError(401, "The CMS session is inactive.");
      }
      if (method === "GET" && pathname === "/v1/profile") return send(response, 200, store.profile(actor));
      if (method === "POST" && pathname === "/v1/profile") {
        const input = await read(request, ["name", "bio", "shared", "expected_version"]);
        if (input.shared === true) {
          await active();
          await tiers(session);
        }
        return send(response, 200, store.saveProfile(actor, input));
      }
      if (method === "GET" && pathname === "/v1/admin/groups") {
        return send(response, 200, { groups: store.managedGroups(actor) });
      }
      if (method === "POST" && pathname === "/v1/admin/groups") {
        if (!permits(actor, "community.manage")) throw new CommunityError(403, "Community manager permission is required.");
        const input = await read(request, ["key", "name", "description", "tiers", "enabled", "expected_version"]);
        if (!Array.isArray(input.tiers)) throw new CommunityError(400, "Choose membership tiers.");
        if (input.tiers.length) {
          const reply = await fetchJson(membership + "/v1/tiers", { maxBytes: 128 * 1024, cache: "no-store" });
          if (reply.status !== 200 || !Array.isArray(reply.data?.tiers)) throw new CommunityError(503, "Membership tiers are unavailable.");
          const defined = new Set(reply.data.tiers.map((entry) => entry.key));
          if (input.tiers.some((entry) => !defined.has(entry))) throw new CommunityError(400, "Choose an active membership tier.");
        }
        return send(response, 200, store.setGroup(actor, input));
      }
      if (method === "GET" && pathname === "/v1/admin/reports") {
        const { offset, ...filters } = pageFilters(searchParams, ["group", "reason", "state"]);
        return send(response, 200, { reports: store.moderatorQueue(actor, offset, filters) });
      }
      if (method === "GET" && pathname === "/v1/admin/audit") {
        return send(response, 200, { events: store.audit(actor, pageFilters(searchParams, []).offset) });
      }
      const moderation = /^\/v1\/admin\/(threads|posts|reports)\/([a-f0-9-]{36})$/u.exec(pathname);
      if (method === "POST" && moderation) {
        return send(response, 200, store.moderate(actor, moderation[1].slice(0, -1), moderation[2], await read(request, ["action", "expected_version"])));
      }

      const groupRoute = /^\/v1\/groups\/([a-z][a-z0-9_-]{0,63})\/threads$/u.exec(pathname);
      const threadRoute = /^\/v1\/threads\/([a-f0-9-]{36})(?:\/(replies|reports))?$/u.exec(pathname);
      if (!(pathname === "/v1/groups" || groupRoute || threadRoute)) return send(response, 404, { error: "Unknown community operation." });
      await active();
      const membershipTiers = await tiers(session);
      if (method === "GET" && pathname === "/v1/groups") return send(response, 200, { groups: store.groups(membershipTiers) });
      if (method === "GET" && groupRoute) {
        const { offset, limit = "50", counts = "false", q: search = "", state = "", order = "activity" } =
          pageFilters(searchParams, ["limit", "counts", "q", "state", "order"]);
        if (!/^\d{1,2}$/u.test(limit) || !["true", "false"].includes(counts)) throw new CommunityError(400, "Invalid discussion page.");
        return send(response, 200, store.threadPage(groupRoute[1], membershipTiers, offset,
          { search, state, order, limit: Number(limit), counts: counts === "true" }));
      }
      if (method === "POST" && groupRoute) return send(response, 201,
        store.create(actor, membershipTiers, groupRoute[1], await read(request, ["title", "body"])));
      if (method === "GET" && threadRoute && !threadRoute[2]) return send(response, 200, store.read(threadRoute[1], membershipTiers, pageFilters(searchParams, []).offset));
      if (method === "POST" && threadRoute?.[2] === "replies") return send(response, 201,
        store.reply(actor, membershipTiers, threadRoute[1], await read(request, ["body"])));
      if (method === "POST" && threadRoute?.[2] === "reports") {
        const result = store.submitReport(actor, membershipTiers, threadRoute[1], await read(request, ["post_id", "reason"]));
        return send(response, result.reused ? 200 : 201, result);
      }
      return send(response, 404, { error: "Unknown community operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof CommunityError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Community is temporarily unavailable." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createCommunityServer({
    cmsOrigin: process.env.COMMUNITY_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    membershipsOrigin: process.env.COMMUNITY_MEMBERSHIPS_ORIGIN ?? "http://127.0.0.1:4331",
    statusBearer: process.env.COMMUNITY_STATUS_BEARER, databasePath: process.env.COMMUNITY_DATABASE_PATH,
  });
  const host = process.env.COMMUNITY_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.COMMUNITY_PORT ?? 4332), host, () => console.log("Community listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
