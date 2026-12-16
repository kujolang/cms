import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openPrivacy, PrivacyError } from "./privacy.mjs";
import { fetchJson, origin } from "./http.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 16 * 1024;
function decimal(value, fallback) {
  if (value === null) return fallback;
  if (!/^\d{1,6}$/u.test(value)) throw new PrivacyError(400, "Use a decimal integer in request filters.");
  return Number(value);
}
function includeAll(value) {
  if (value === null || value === "false") return false;
  if (value === "true") return true;
  throw new PrivacyError(400, "Use all=true or all=false.");
}
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new PrivacyError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new PrivacyError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new PrivacyError(413, "Request exceeds 16 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new PrivacyError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new PrivacyError(400, "Unsupported privacy request fields.");
  }
  return data;
}

export function createPrivacyServer({
  cmsOrigin, statusBearer, retentionSecret, stores, erasureOrigin, erasureBearer, databasePath = ".data/privacy.sqlite", now,
} = {}) {
  const base = origin(cmsOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32 || statusBearer === retentionSecret) {
    throw new Error("Configure distinct status and retention secrets.");
  }
  const gateway = erasureOrigin ? origin(erasureOrigin) : null;
  if ((gateway || erasureBearer) && (!gateway || typeof erasureBearer !== "string" ||
      !/^[!-~]{32,256}$/u.test(erasureBearer) || [statusBearer, retentionSecret].includes(erasureBearer))) {
    throw new Error("Set a dedicated erasure gateway origin and bearer together.");
  }
  const service = digest("Bearer " + statusBearer);
  const store = openPrivacy({ path: databasePath, retentionSecret, now, stores });

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024,
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) {
      throw new PrivacyError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    }
    return reply.data.data;
  }
  async function active() {
    const registry = await cms("/v1/extensions/catalog");
    if (!registry.plugins?.some((item) => item.status === "active" && item.manifest?.key === "privacy_manager")) {
      throw new PrivacyError(404, "Privacy Manager is inactive.");
    }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) {
        throw new PrivacyError(400, "Invalid request URL.");
      }
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      if (method === "GET" && pathname === "/v1/policy") {
        await active();
        return send(response, 200, store.policy());
      }

      const bearer = request.headers.authorization ?? "";
      if (request.headers.origin) throw new PrivacyError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(bearer), service)) throw new PrivacyError(401, "The status bearer is required.");
        return send(response, 200, store.stats());
      }
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(bearer)?.[1];
      if (!token) throw new PrivacyError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", token);
      const actor = identity.user;
      if (!identity.authenticated || !Number.isSafeInteger(actor?.id) || actor.id <= 0 || actor.status !== "active") {
        throw new PrivacyError(401, "The CMS session is inactive.");
      }
      if (method === "POST" && pathname === "/v1/policy") {
        await active();
        return send(response, 201, store.updatePolicy(actor, await read(request, ["expected_version", "purposes", "retention"])));
      }
      if (method === "GET" && pathname === "/v1/consent") {
        await active();
        return send(response, 200, store.currentConsent(actor));
      }
      if (method === "POST" && pathname === "/v1/consent") {
        const input = await read(request, ["expected_policy", "expected_revision", "grants"]);
        if (!Array.isArray(input.grants) || input.grants.length) await active();
        return send(response, 200, store.recordConsent(actor, input));
      }
      if (method === "GET" && pathname === "/v1/requests") {
        if (new Set(searchParams.keys()).size !== searchParams.size ||
            [...searchParams.keys()].some(key => !["offset", "all", "state", "kind", "before", "limit"].includes(key)) ||
            (searchParams.has("before") && searchParams.has("offset"))) throw new PrivacyError(400,"Ambiguous request filters or pagination.");
        const offset = decimal(searchParams.get("offset"), 0);
        const all = includeAll(searchParams.get("all"));
        const before = searchParams.get("before");
        const limit = decimal(searchParams.get("limit"), 100);
        const requests = store.list(actor, offset, all, { state: searchParams.get("state"), kind: searchParams.get("kind"), lookahead: true, before, limit });
        return send(response, 200, { requests: requests.slice(0,limit),
          next_offset: before === null && requests.length > limit && offset + limit <= 100_000 ? offset + limit : null,
          next_before: requests.length > limit ? requests[limit-1].id : null });
      }
      if (method === "GET" && pathname === "/v1/requests/overview") {
        if (new Set(searchParams.keys()).size !== searchParams.size || [...searchParams.keys()].some(key=>!["all","overdue_days"].includes(key))) {
          throw new PrivacyError(400,"Invalid request summary filters.");
        }
        return send(response,200,store.requestSummary(actor,includeAll(searchParams.get("all")),decimal(searchParams.get("overdue_days"),7)));
      }
      if (method === "POST" && pathname === "/v1/requests") {
        await active();
        const input = await read(request, ["kind"]);
        const result = store.request(actor, input.kind);
        return send(response, result.reused ? 200 : 201, result);
      }
      const detail = /^\/v1\/requests\/([a-f0-9-]{36})(?:\/(decision|export|erase|actions|coverage|receipts|erase-external))?$/u.exec(pathname);
      if (method === "GET" && detail?.[2] === "coverage") return send(response,200,store.coverage(actor, detail[1]));
      if (method === "POST" && detail?.[2] === "erase-external") {
        if (!gateway) throw new PrivacyError(503, "External erasure is not configured.");
        const input = await read(request, ["store", "expected_version", "apply"]);
        await active();
        const { digest: existing, ...plan } = store.erasurePlan(actor, detail[1], input);
        if (existing) return send(response, 200, { request_id: detail[1], store: input.store, reused: true });
        const key = plan.request_id + ":" + plan.store;
        const headers = { authorization: "Bearer " + erasureBearer };
        const path = gateway + "/v1/erasures/" + encodeURIComponent(key);
        const sent = await fetchJson(path, { method: "PUT", headers: { ...headers, "content-type": "application/json",
          "idempotency-key": key }, body: JSON.stringify(plan) });
        if (![200, 201, 202].includes(sent.status)) throw new PrivacyError(502, "Check erasure gateway status.");
        const observed = await fetchJson(path, { headers, cache: "no-store" });
        const receipt = observed.data;
        if (observed.status !== 200 || receipt?.state !== "erased" ||
            !Object.entries(plan).every(([name, value]) => receipt[name] === value) ||
            typeof receipt.digest !== "string" || !/^[0-9a-f]{64}$/u.test(receipt.digest)) {
          throw new PrivacyError(502, "External erasure is unconfirmed. Retry the same request.");
        }
        return send(response, 200, store.recordReceipt(actor, detail[1], { ...input, digest: receipt.digest }, true));
      }
      if (method === "POST" && detail?.[2] === "receipts") {
        await active();
        return send(response,200,store.recordReceipt(actor, detail[1], await read(request, ["store","digest","expected_version"])));
      }
      if (method === "GET" && detail && !detail[2]) return send(response, 200, store.detail(actor, detail[1]));
      if (method === "GET" && detail?.[2] === "actions") return send(response,200,store.actions(actor,detail[1]));
      if (method === "POST" && detail?.[2] === "decision") return send(response, 200,
        store.decide(actor, detail[1], await read(request, ["expected_version", "decision", "reason"])));
      if (method === "POST" && detail?.[2] === "erase") return send(response, 200,
        store.erase(actor, detail[1], await read(request, ["expected_version", "apply"])));
      if (method === "POST" && detail?.[2] === "export") {
        const data = store.export(actor, detail[1]);
        response.setHeader("content-disposition", 'attachment; filename="privacy-export-' + detail[1] + '.json"');
        return send(response, 200, data);
      }
      if (method === "GET" && pathname === "/v1/admin/audit") {
        if (searchParams.size > 1 || [...searchParams.keys()].some(key => key !== "offset")) {
          throw new PrivacyError(400, "Use one audit offset.");
        }
        return send(response, 200, { events: store.audit(actor, decimal(searchParams.get("offset"), 0)) });
      }
      if (method === "POST" && pathname === "/v1/admin/retention") {
        return send(response, 200, store.retention(actor, await read(request, ["expected_policy", "apply", "signature"])));
      }
      return send(response, 404, { error: "Unknown privacy operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof PrivacyError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Privacy Manager could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createPrivacyServer({
    cmsOrigin: process.env.PRIVACY_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    statusBearer: process.env.PRIVACY_STATUS_BEARER, retentionSecret: process.env.PRIVACY_RETENTION_SECRET,
    databasePath: process.env.PRIVACY_DATABASE_PATH,
    erasureOrigin: process.env.PRIVACY_ERASURE_ORIGIN, erasureBearer: process.env.PRIVACY_ERASURE_BEARER,
    stores: process.env.PRIVACY_EXTERNAL_STORES?.split(",").map(value => value.trim()),
  });
  const host = process.env.PRIVACY_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.PRIVACY_PORT ?? 4330), host, () => console.log("Privacy Manager listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
