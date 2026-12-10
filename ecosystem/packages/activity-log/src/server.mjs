import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openAudit, activityPage, ActivityError, summarizePage } from "./audit.mjs";
import { fetchJson, origin } from "./http.mjs";

const patterns = new Set(["/activity", "/v1/activity", "/v1/activity/export", "/v1/activity/summary"]);
export function createActivityServer({ dbFile, cmsOrigin }) {
  const cms = origin(cmsOrigin);
  const audit = openAudit(dbFile);
  const send = (res, status, body, mime = "application/json; charset=utf-8", extra = {}) => res.writeHead(status, {
    "Content-Type": mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", ...extra,
  }).end(typeof body === "string" ? body : JSON.stringify(body));

  const server = createServer({ requestTimeout: 8000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (request.method !== "GET" || !request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1500) {
        throw new ActivityError(404, "Unknown activity operation");
      }
      const { pathname, searchParams } = new URL(request.url, cms);
      if (pathname === "/health") return send(response, 200, { ready: true });
      if (!patterns.has(pathname)) throw new ActivityError(404, "Unknown activity operation");
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(request.headers.authorization ?? "")?.[1];
      if (!session || request.headers.origin) throw new ActivityError(401, "A trusted CMS reviewer session is required");
      const profile = await fetchJson(cms + "/v1/auth/me", { headers: { "x-cms-session": session } });
      const actor = profile.data?.data?.user;
      const exportFile = pathname.endsWith("/export");
      const eligible = exportFile ? ["*", "activity.*", "activity.export"] :
        ["*", "activity.*", "activity.read", "activity.export"];
      if (profile.status !== 200 || profile.data?.data?.authenticated !== true || actor?.status !== "active" ||
          !actor.permissions?.some(permission => eligible.includes(permission))) {
        throw new ActivityError(403, "Activity permission is required");
      }
      const installed = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 2 * 1024 * 1024 });
      if (installed.status !== 200 || installed.data?.ok !== true) throw new ActivityError(503, "CMS activity is unavailable");
      if (!installed.data.data.plugins?.some(item => item.status === "active" && item.manifest?.key === "activity_log")) {
        throw new ActivityError(404, "Activity Log is inactive");
      }
      for (const name of ["action", "actor", "target_type", "target_id", "status", "method"]) {
        if (searchParams.get(name) === "" && searchParams.getAll(name).length === 1) searchParams.delete(name);
      }
      if (pathname === "/v1/activity/summary") {
        if (searchParams.has("after")) throw new ActivityError(400,"Use a descending activity window for summaries");
        if (!searchParams.has("limit")) searchParams.set("limit","100");
        return send(response,200,summarizePage(audit.list(searchParams,1000)));
      }
      const page = audit.list(searchParams, exportFile ? 1000 : 100);
      if (exportFile) return send(response, 200, { schema: "kujo.cms.activity-export/v1", ...page }, undefined,
        { "Content-Disposition": 'attachment; filename="cms-activity.json"' });
      if (pathname === "/activity") return send(response, 200, activityPage(page, searchParams), "text/html; charset=utf-8");
      return send(response, 200, page);
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof ActivityError ? error.status : 503,
        { error: error instanceof ActivityError ? error.message : "CMS activity is temporarily unavailable" });
    }
  });
  server.on("close", audit.close);
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.ACTIVITY_PORT ?? 4334);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid ACTIVITY_PORT");
  createActivityServer({ cmsOrigin: process.env.CMS_ORIGIN, dbFile: process.env.CMS_DB_PATH }).listen(port, "127.0.0.1");
}
