import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_BODY_BYTES, page, RuleError } from "./rules.mjs";
import { openStore } from "./store.mjs";

const bearerDigest = (value) => createHash("sha256").update(value).digest();

function send(response, status, body, type = "application/json; charset=utf-8") {
  const text = type.startsWith("application/json") ? JSON.stringify(body) : body;
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": type,
    "content-length": Buffer.byteLength(text),
    "x-content-type-options": "nosniff",
  });
  response.end(text);
}

async function readJson(request, supportedFields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new RuleError("invalid_content_type", "Content-Type must be application/json.", 415);
  }
  if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) {
    throw new RuleError("request_too_large", "The request exceeds 128 KiB.", 413);
  }

  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new RuleError("request_too_large", "The request exceeds 128 KiB.", 413);
    chunks.push(chunk);
  }

  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new RuleError("invalid_json", "The request must be valid UTF-8 JSON.", 400);
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !supportedFields.includes(key))) {
    throw new RuleError("invalid_request", "The request must use the documented fields.", 400);
  }
  return data;
}

function reportFilters(query, fields) {
  const seen = new Set();
  for (const key of query.keys()) {
    if (!fields.includes(key) || seen.has(key)) {
      throw new RuleError("invalid_filter", "Use each supported report filter at most once.", 400);
    }
    seen.add(key);
  }
}

export function createRedirectServer({
  adminBearer,
  frontendBearer,
  monitorKey = "",
  retentionDays = 14,
  databasePath = ".data/redirect-manager.sqlite",
  now,
} = {}) {
  if (typeof adminBearer !== "string" || adminBearer.length < 32) throw new Error("Set a 32-character or longer REDIRECT_ADMIN_BEARER.");
  if (typeof frontendBearer !== "string" || frontendBearer.length < 32) throw new Error("Set a 32-character or longer REDIRECT_FRONTEND_BEARER.");
  if (adminBearer === frontendBearer) throw new Error("Use separate administration and frontend credentials.");
  if (monitorKey && (monitorKey.length < 32 || [adminBearer, frontendBearer].includes(monitorKey))) {
    throw new Error("Use a distinct monitor key with at least 32 characters.");
  }
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 30) throw new Error("Retention must be 1 to 30 UTC days.");

  const adminDigest = bearerDigest("Bearer " + adminBearer);
  const frontendDigest = bearerDigest("Bearer " + frontendBearer);
  const store = openStore({ databasePath: resolve(databasePath), monitorKey, retentionDays, now });

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, connectionsCheckingInterval: 1_000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      const pathname = url.pathname;
      if (method === "GET" && pathname === "/health") {
        const ready = store.healthy();
        return send(response, ready ? 200 : 503, { ready });
      }

      const frontend = pathname === "/v1/fallback";
      const expected = frontend ? frontendDigest : adminDigest;
      if (request.headers.origin || !timingSafeEqual(bearerDigest(request.headers.authorization ?? ""), expected)) {
        return send(response, 401, { error: { code: "unauthorized", message: "An appropriate server bearer is required." } });
      }

      if (method === "POST" && frontend) {
        const { source, record = false } = await readJson(request, ["source", "record"]);
        if (typeof record !== "boolean") throw new RuleError("invalid_record", "record must be a boolean.");
        const redirect = store.resolve(source);
        if (!redirect && record) store.recordMiss(source);
        return send(response, 200, { redirect });
      }
      if (method === "GET" && pathname === "/v1/rules") {
        reportFilters(url.searchParams, ["limit", "offset", "status"]);
        const limit = page(url.searchParams.get("limit"), 25, 100, "limit");
        const offset = page(url.searchParams.get("offset"), 0, 5_000, "offset");
        if (limit === 0) throw new RuleError("invalid_pagination", "limit must be positive.");
        const filter = url.searchParams.get("status");
        if (filter !== null && !["301", "302", "307", "308"].includes(filter)) {
          throw new RuleError("invalid_status", "Select a supported redirect status.");
        }
        return send(response, 200, store.list(limit, offset, filter === null ? null : Number(filter)));
      }
      if (method === "GET" && pathname === "/v1/rules.csv") {
        return send(response, 200, store.exportCsv(), "text/csv; charset=utf-8");
      }
      if (method === "GET" && pathname === "/v1/rules/trace") {
        reportFilters(url.searchParams, ["source"]);
        return send(response, 200, store.trace(url.searchParams.get("source")));
      }
      if (method === "POST" && pathname === "/v1/rules/review") {
        return send(response, 200, store.importCsv(await readJson(request, ["csv", "replace"]), true));
      }
      if (method === "POST" && pathname === "/v1/rules/import") {
        return send(response, 200, store.importCsv(await readJson(request, ["csv", "dry_run", "replace", "reviewed_digest"])));
      }
      if (method === "POST" && pathname === "/v1/rules/remove") {
        const { source, expected } = await readJson(request, ["source", "expected"]);
        return send(response, 200, store.remove(source, expected));
      }
      if (method === "GET" && pathname === "/v1/misses") {
        reportFilters(url.searchParams, ["limit", "offset"]);
        const limit = page(url.searchParams.get("limit"), 25, 100, "limit");
        const offset = page(url.searchParams.get("offset"), 0, 5_000, "offset");
        if (limit === 0) throw new RuleError("invalid_pagination", "limit must be positive.");
        return send(response, 200, store.misses(limit, offset));
      }
      if (method === "POST" && pathname === "/v1/misses/fingerprint") {
        const { source } = await readJson(request, ["source"]);
        return send(response, 200, store.fingerprint(source));
      }
      return send(response, 404, { error: { code: "not_found", message: "Unknown operation." } });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof RuleError) {
        if (error.status === 413) response.setHeader("connection", "close");
        return send(response, error.status, { error: { code: error.code, message: error.message } });
      }
      return send(response, 503, { error: { code: "unavailable", message: "Redirect Manager is unavailable." } });
    }
  });

  server.maxConnections = 128;
  server.on("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createRedirectServer({
    adminBearer: process.env.REDIRECT_ADMIN_BEARER,
    frontendBearer: process.env.REDIRECT_FRONTEND_BEARER,
    monitorKey: process.env.REDIRECT_MONITOR_KEY,
    retentionDays: Number(process.env.REDIRECT_RETENTION_DAYS ?? 14),
    databasePath: process.env.REDIRECT_DATABASE_PATH,
  });
  const host = process.env.REDIRECT_HOST ?? "127.0.0.1";
  const port = Number(process.env.REDIRECT_PORT ?? 4318);
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
  server.listen(port, host, () => console.log("Redirect Manager listening on " + host + ":" + server.address().port));
}
