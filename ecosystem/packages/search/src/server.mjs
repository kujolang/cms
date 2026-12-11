import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { InvalidSearch, openIndex, previewChecks, previewInput, searchInput } from "./index.mjs";
import { readPreviewBody } from "./preview.mjs";

const MINUTE = 60_000;
const digest = (text) => createHash("sha256").update(text).digest();

function send(response, status, data, headers = {}) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body), "x-content-type-options": "nosniff", ...headers,
  });
  response.end(body);
}

function metricsStore(path, now) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS query_days (day INTEGER PRIMARY KEY, queries INTEGER NOT NULL, empty INTEGER NOT NULL) STRICT;
  `);
  const date = () => Math.floor(now() / 86_400_000);
  const prune = db.prepare("DELETE FROM query_days WHERE day < ?");
  const write = db.prepare(`
    INSERT INTO query_days VALUES (?, 1, ?)
    ON CONFLICT(day) DO UPDATE SET queries = queries + 1, empty = empty + excluded.empty
  `);
  const read = db.prepare("SELECT day, queries, empty FROM query_days ORDER BY day DESC LIMIT 30");
  prune.run(date() - 29);
  return {
    add(empty) {
      const today = date();
      prune.run(today - 29);
      write.run(today, Number(empty));
    },
    read() {
      prune.run(date() - 29);
      return { days: read.all().map(({ day, queries, empty }) => ({
        date: new Date(day * 86_400_000).toISOString().slice(0, 10), queries, empty,
      })) };
    },
    close() { db.close(); },
  };
}

export function createSearchServer({
  cmsOrigin, siteOrigin, adminBearer, refreshSeconds = 300, metricsPath = ".data/search.sqlite",
  weights, maxDocuments, requestsPerMinute = 12, now = Date.now,
} = {}) {
  if (typeof adminBearer !== "string" || adminBearer.length < 32) throw new Error("Set SEARCH_ADMIN_BEARER to at least 32 characters.");
  if (!Number.isInteger(refreshSeconds) || refreshSeconds < 60 || refreshSeconds > 3600) {
    throw new Error("SEARCH_REFRESH_SECONDS must be 60 to 3,600.");
  }
  if (!Number.isInteger(requestsPerMinute) || requestsPerMinute < 1 || requestsPerMinute > 300) {
    throw new Error("SEARCH_REQUESTS_PER_MINUTE must be 1 to 300.");
  }
  const admin = digest("Bearer " + adminBearer);
  const index = openIndex({ cmsOrigin, siteOrigin, weights, maxDocuments });
  const metrics = metricsStore(metricsPath, now);
  let minute = -1;
  let issued = 0;
  let pending = 0;
  let metricsIncomplete = false;
  let previewMinute = -1;
  let previewsIssued = 0;
  let previewPending = false;
  let refreshPending = false;
  let refreshDispatch;
  const closing = new AbortController();
  const refresh = () => index.refresh().catch(() => {});
  async function queuedRefresh() {
    try {
      const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(4000)]);
      if (!await index.active(signal)) {
        index.degrade();
        return;
      }
      if (!closing.signal.aborted) await index.refresh();
    } catch {
      if (!closing.signal.aborted) index.degrade();
    } finally {
      refreshPending = false;
    }
  }

  async function queryActiveIndex(input) {
    const signal = AbortSignal.timeout(5_000);
    if (!await index.active(signal)) return null;
    return index.query(input, signal);
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 2048) {
        return send(response, 400, { error: "Invalid request URL." });
      }
      const url = new URL(request.url, "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/health") {
        const { ready } = index.status();
        return send(response, ready ? 200 : 503, { ready });
      }
      if (request.method === "GET" && url.pathname === "/v1/search") {
        const input = searchInput(url.searchParams);
        const current = Math.floor(now() / MINUTE);
        if (current !== minute) { minute = current; issued = 0; }
        if (issued >= requestsPerMinute || pending >= 3) {
          return send(response, 429, { error: "Search is busy." }, { "retry-after": "60" });
        }
        if (!index.status().ready) return send(response, 503, { error: "Search index is preparing." });
        issued += 1;
        pending += 1;
        try {
          const result = await queryActiveIndex(input);
          if (!result) return send(response, 404, { error: "Search is inactive." });
          try { metrics.add(result.results.length === 0); }
          catch {
            if (!metricsIncomplete) process.emitWarning("Search metrics were not recorded for every query.", { code: "SEARCH_METRICS" });
            metricsIncomplete = true;
          }
          return send(response, 200, result);
        } finally {
          pending -= 1;
        }
      }

      if (request.headers.origin || !timingSafeEqual(digest(request.headers.authorization ?? ""), admin)) {
        return send(response, 401, { error: "An operator bearer is required." });
      }
      if (request.method === "GET" && url.pathname === "/v1/index") {
        const state = index.status();
        return send(response, 200, { ...state, last_refresh: state.last_refresh ?? "", refresh_pending: refreshPending });
      }
      if (request.method === "GET" && url.pathname === "/v1/metrics") {
        return send(response, 200, { ...metrics.read(), ...(metricsIncomplete && { incomplete: true }) });
      }
      if (request.method === "POST" && url.pathname === "/v1/index/preview") {
        if (url.search || request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return send(response, 400, { error: "Supply synthetic search parameters in a JSON body only." });
        }
        const bytes = await readPreviewBody(request.iterator({ destroyOnReturn: false }));
        if (!bytes) return send(response, 413, { error: "Request body is too large." }, { connection: "close" });
        let body;
        try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
        catch { throw new InvalidSearch("Malformed synthetic search JSON."); }
        const { input, expectedTopId, within, constraints } = previewInput(body);
        const current = Math.floor(now() / MINUTE);
        if (current !== previewMinute) { previewMinute = current; previewsIssued = 0; }
        if (previewsIssued >= 6 || previewPending) {
          return send(response, 429, { error: "Relevance preview is busy." }, { "retry-after": "60" });
        }
        if (!index.status().ready) return send(response, 503, { error: "Search index is preparing." });
        previewsIssued += 1;
        previewPending = true;
        try {
          const needsLookahead = constraints.require_complete || constraints.max_results === input.limit;
          const inspected = await queryActiveIndex(needsLookahead ? { ...input, limit: input.limit + 1 } : input);
          if (!inspected) return send(response, 404, { error: "Search is inactive." });
          const topHit = inspected.results[0]?.id ?? null;
          const result = {
            results: inspected.results.slice(0, input.limit),
            truncated: inspected.truncated || inspected.results.length > input.limit,
          };
          const rank = within !== undefined ? result.results.findIndex(item => item.id === expectedTopId) + 1 : 0;
          const checks = previewChecks(result, constraints);
          if (checks.maximum_met && (inspected.truncated || inspected.results.length > constraints.max_results)) checks.maximum_met = false;
          const hasChecks = Object.keys(checks).length > 0;
          const rankMet = within !== undefined ? rank > 0 && rank <= within :
            expectedTopId === undefined || expectedTopId === topHit;
          return send(response, 200, {
            ...result, top_hit: topHit,
            ...(within !== undefined && { expected_rank: rank || null }),
            ...(hasChecks && { checks }),
            ...(hasChecks || expectedTopId !== undefined ? { expectation_met: rankMet && Object.values(checks).every(Boolean) } : {}),
          });
        } finally {
          previewPending = false;
        }
      }
      const queued = url.pathname === "/v1/index/refresh/queue";
      if (request.method === "POST" && (queued || url.pathname === "/v1/index/refresh")) {
        let size = 0;
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > 1024) return send(response, 413, { error: "Request body is too large." }, { connection: "close" });
        }
        if (queued) {
          const coalesced = refreshPending;
          if (!coalesced) {
            // A CMS Ability waits for this reply. Start the source read after
            // admission so it can reach CMS even on a single-worker runtime.
            refreshPending = true;
            refreshDispatch = setImmediate(() => {
              refreshDispatch = undefined;
              void queuedRefresh();
            });
          }
          return send(response, 202, { accepted: true, coalesced, status_path: "/v1/index" });
        }
        return send(response, 200, await index.refresh());
      }
      return send(response, 404, { error: "Unknown operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof InvalidSearch) return send(response, 400, { error: error.message });
      return send(response, 503, { error: "The public CMS source or search index is unavailable." });
    }
  });
  server.maxConnections = 64;

  server.once("listening", refresh);
  const timer = setInterval(refresh, refreshSeconds * 1000).unref();
  server.once("close", () => {
    clearInterval(timer);
    if (refreshDispatch) clearImmediate(refreshDispatch);
    closing.abort();
    metrics.close();
    void index.close();
  });
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createSearchServer({
    cmsOrigin: process.env.SEARCH_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    siteOrigin: process.env.SEARCH_SITE_ORIGIN,
    adminBearer: process.env.SEARCH_ADMIN_BEARER,
    metricsPath: process.env.SEARCH_METRICS_PATH,
    weights: process.env.SEARCH_WEIGHTS?.split(",").map(Number),
    maxDocuments: Number(process.env.SEARCH_MAX_DOCUMENTS ?? 2000),
    refreshSeconds: Number(process.env.SEARCH_REFRESH_SECONDS ?? 300),
    requestsPerMinute: Number(process.env.SEARCH_REQUESTS_PER_MINUTE ?? 12),
  });
  const host = process.env.SEARCH_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.SEARCH_PORT ?? 4319), host, () => console.log("Search listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
