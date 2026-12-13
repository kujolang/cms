import { constants } from "node:fs";
import { createServer } from "node:http";
import { open } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { parseReview, review } from "./review.mjs";
import { activityAlerts, securityActivity, summarizeActivity } from "./activity.mjs";

function send(response, status, value) {
  return response.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(value));
}

export async function roleInventory(read) {
  const roles = [];
  const keys = new Set();
  while (roles.length < 500) {
    const { status, data } = await Promise.resolve().then(() => read(roles.length)).catch(() => ({}));
    const page = data?.data;
    if (status !== 200 || !Array.isArray(page?.items) || page.items.length > 100 ||
        (page.offset !== undefined && page.offset !== roles.length)) return { roles, role_scope: roles.length ? "partial" : "unavailable" };
    for (const row of page.items) {
      if (typeof row?.role_key !== "string" || keys.has(row.role_key)) return { roles, role_scope: "partial" };
      keys.add(row.role_key);
      roles.push(row);
    }
    if (page.items.length < 100) return { roles, role_scope: "complete" };
  }
  return { roles, role_scope: "partial" };
}

export function createSecurityCenter({ cmsOrigin, activityOrigin, configuration, now }) {
  const base = origin(cmsOrigin);
  const activityBase = activityOrigin ? origin(activityOrigin) : null;
  const config = parseReview(configuration);
  async function anonymous(path) {
    try {
      const response = await fetch(base + path, { signal: AbortSignal.timeout(3500), redirect: "manual", credentials: "omit" });
      void response.body?.cancel().catch(() => {});
      return response.status;
    } catch {
      return null;
    }
  }

  return createServer({ requestTimeout: 9000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") return send(response, 200, { ready: true });
      const alertsOnly = request.url === "/v1/alerts";
      if (request.method !== "GET" || (!alertsOnly && request.url !== "/v1/review")) {
        return send(response, 404, { error: "Unknown review operation" });
      }
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(request.headers.authorization ?? "")?.[1];
      if (request.headers.origin || !token) return send(response, 401, { error: "A trusted CMS reviewer session is required" });
      const headers = { "x-cms-session": token };
      const profile = await fetchJson(base + "/v1/auth/me", { headers });
      const user = profile.data?.data?.user;
      const permission = alertsOnly ? "security.alerts" : "security.review";
      if (profile.status !== 200 || profile.data?.data?.authenticated !== true || user?.status !== "active" ||
          !Array.isArray(user.permissions) ||
          !user.permissions.some(value => ["*", "security.*", permission].includes(value))) {
        return send(response, 403, { error: "The CMS role lacks permission for this security operation" });
      }
      const catalog = await fetchJson(base + "/v1/extensions/catalog", { maxBytes: 2 * 1024 * 1024 });
      if (!catalog.data?.data?.plugins?.some(item => item.status === "active" && item.manifest?.key === "security_center")) {
        return send(response, 404, { error: "Security Center is inactive" });
      }
      const [management, contact, policy, activity] = await Promise.all([
        anonymous("/v1/extensions/manage"), anonymous("/.well-known/security.txt"),
        alertsOnly ? { role_scope: "skipped" } : roleInventory(offset => fetchJson(base + "/v1/auth/roles?limit=100&offset=" + offset,
          { headers, maxBytes: 1024 * 1024 })),
        securityActivity(activityBase, token),
      ]);
      const report = review(config, {
        https: base.startsWith("https:"), management_status: management, security_txt: contact,
        ...policy,
      }, now);
      const notices = activityAlerts(activity);
      const activity_summary = summarizeActivity(activity);
      if (alertsOnly) {
        return send(response, 200, { schema: "kujo.cms.security-alerts/v1",
          activity_status: activity.status, more_activity_available: activity.more_available,
          activity_summary,
          alerts: [...report.alerts, ...notices] });
      }
      return send(response, 200, { ...report, activity, activity_summary });
    } catch {
      if (!response.destroyed) return send(response, 503, { error: "CMS security evidence is temporarily unavailable" });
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
  const port = Number(process.env.SECURITY_CENTER_PORT ?? 4335);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid SECURITY_CENTER_PORT");
  createSecurityCenter({ cmsOrigin: process.env.CMS_ORIGIN, activityOrigin: process.env.SECURITY_CENTER_ACTIVITY_URL,
    configuration: await loadConfiguration(process.env.SECURITY_CENTER_REVIEW),
  }).listen(port, "127.0.0.1");
}
