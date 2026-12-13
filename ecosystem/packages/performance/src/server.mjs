import { constants } from "node:fs";
import { createServer } from "node:http";
import { open } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { budgets, compareReports, measure } from "./measure.mjs";

const send = (res, status, data) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(data));

export function createPerformanceServer({ cmsOrigin, publicOrigin, profile, cacheOrigin, cacheToken, run = measure }) {
  const cms = origin(cmsOrigin);
  const site = origin(publicOrigin);
  const approved = budgets(profile);
  const cache = cacheOrigin ? origin(cacheOrigin) : null;
  if (cache && !/^[A-Za-z0-9_-]{32,128}$/u.test(cacheToken ?? "")) {
    throw new Error("A cache adapter requires a dedicated credential.");
  }
  let snapshot;
  let previous;
  let lastFailure;
  let checking = false;
  let purging = false;
  return createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      if (!["/v1/report", "/v1/report/comparison", "/v1/probes", "/v1/report/invalidate", "/v1/cache/purge"].includes(url)) {
        return send(response, 404, { error: "Unknown performance operation" });
      }
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
      if (headers.origin || !token) return send(response, 401, { error: "A trusted CMS session is required" });
      const profile = await fetchJson(cms + "/v1/auth/me", { headers: { "x-cms-session": token } });
      const identity = profile.data?.data;
      const actor = identity?.user;
      const permissions = method === "GET" ? ["*", "performance.*", "performance.read", "performance.manage"] :
        ["*", "performance.*", "performance.manage"];
      if (!identity?.authenticated || actor?.status !== "active" || !actor.permissions?.some(value => permissions.includes(value))) {
        return send(response, 403, { error: "Performance permission is required" });
      }
      const catalog = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 2 * 1024 * 1024 });
      if (catalog.data?.ok !== true) return send(response, 503, { error: "CMS readiness is unavailable" });
      if (!catalog.data.data.plugins?.some(item => item.status === "active" && item.manifest?.key === "performance")) {
        return send(response, 404, { error: "Performance is inactive" });
      }
      if (method === "GET" && url === "/v1/report") return send(response, 200, { checking, purging, cache_configured: !!cache, report: snapshot ?? null,
        ...(lastFailure && { last_probe_failure: lastFailure }) });
      if (method === "GET" && url === "/v1/report/comparison") return send(response, 200, { checking, comparison: compareReports(previous, snapshot) });
      if (method === "POST" && url === "/v1/probes") {
        if (checking || purging) return send(response, 409, { error: "Wait for the current operation" });
        checking = true;
        setImmediate(async () => {
          try {
            const next = await run({ site, profile: approved });
            if (snapshot?.routes) previous = snapshot;
            snapshot = next;
            lastFailure = undefined;
          }
          catch {
            lastFailure = "A configured route could not be measured";
            if (!snapshot) snapshot = { passed: false, error: lastFailure };
          }
          finally { checking = false; }
        });
        return send(response, 202, { measuring: true });
      }
      if (method === "POST" && url === "/v1/report/invalidate") {
        if (checking) return send(response, 409, { error: "Wait for the current measurement" });
        const dropped = !!snapshot;
        snapshot = undefined;
        previous = undefined;
        lastFailure = undefined;
        return send(response, 200, { invalidated: dropped });
      }
      if (method === "POST" && url === "/v1/cache/purge") {
        if (!cache) return send(response, 409, { error: "No site cache adapter is configured" });
        if (headers["transfer-encoding"] || (headers["content-length"] && headers["content-length"] !== "0")) {
          return send(response, 400, { error: "The purge uses only the configured routes" });
        }
        if (checking || purging) return send(response, 409, { error: "Wait for the current operation" });
        const paths = approved.routes.map(route => route.path);
        purging = true;
        try {
          const result = await fetch(cache + "/v1/cache/purge", {
            method: "POST", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4000),
            headers: { authorization: "Bearer " + cacheToken, "content-type": "application/json" },
            body: JSON.stringify({ paths }),
          });
          void result.body?.cancel().catch(() => {});
          if (result.status !== 204) return send(response, 502, { error: "Cache adapter did not confirm invalidation" });
          snapshot = undefined;
          previous = undefined;
          lastFailure = undefined;
          return send(response, 200, { invalidated_paths: paths });
        } finally { purging = false; }
      }
      return send(response, 404, { error: "Unknown performance operation" });
    } catch {
      if (!response.destroyed) return send(response, 503, { error: "Performance service is unavailable" });
    }
  });
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let length = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      length += chunk.length;
      if (length > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PERFORMANCE_PORT ?? 4339);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid PERFORMANCE_PORT");
  createPerformanceServer({
    cmsOrigin: process.env.CMS_ORIGIN, publicOrigin: process.env.PERFORMANCE_SITE_ORIGIN,
    profile: await loadConfiguration(process.env.PERFORMANCE_BUDGETS),
    cacheOrigin: process.env.PERFORMANCE_CACHE_ORIGIN, cacheToken: process.env.PERFORMANCE_CACHE_TOKEN,
  }).listen(port, "127.0.0.1");
}
