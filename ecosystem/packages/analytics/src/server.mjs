import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const stamp = 86_400_000;
const label = /^[a-z0-9][a-z0-9_-]{0,39}$/u;
const href = /^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*$/u;
const domain = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;
const hash = value => createHash("sha256").update(value).digest();
const reportGroups = ["day", "event", "path", "campaign", "referrer"];
const calendarDay = value => new Date(value * stamp).toISOString().slice(0, 10);

const dashboard = new Map([
  ["/admin", ["dashboard.html", "text/html"]],
  ["/assets/analytics-dashboard.mjs", ["dashboard.mjs", "text/javascript"]],
  ["/assets/analytics-dashboard.css", ["dashboard.css", "text/css"]],
].map(([path, [file, mime]]) => [path, { body: readFileSync(new URL(file, import.meta.url)), mime }]));

function dashboardResponse(reply, asset) {
  reply.writeHead(200, {
    "content-type": asset.mime + "; charset=utf-8", "content-length": asset.body.byteLength,
    "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  }).end(asset.body);
}


class InputError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function response(reply, status, result) {
  const body = status === 204 ? "" : JSON.stringify(result);
  reply.writeHead(status, { "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  reply.end(body);
}
async function requestJSON(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new InputError(415, "Content-Type must be application/json");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 1024) throw new InputError(413, "Analytics payload exceeds one KiB");
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new InputError(400, "Invalid JSON payload"); }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !["event", "path", "campaign", "referrer"].includes(key))) {
    throw new InputError(400, "Unknown analytics payload fields");
  }
  return input;
}
function setOf(values, maximum, check, name) {
  if (!Array.isArray(values) || values.length > maximum ||
      values.some(value => typeof value !== "string" || !check(value))) throw new Error(`Invalid ${name}`);
  if (new Set(values).size !== values.length) throw new Error(`Duplicate ${name}`);
  return new Set(values);
}

function parseReport(search, today, retentionDays) {
  const values = Object.fromEntries(search);
  if (search.size !== Object.keys(values).length ||
      Object.keys(values).some(key => !["from", "to", "group", "event", "campaign", "path", "referrer", "fill_days", "limit", "offset"].includes(key))) {
    throw new InputError(400, "Unexpected or duplicate report parameter");
  }
  function parseDay(value, fallback) {
    if (value === undefined) return fallback;
    const number = Date.parse(value) / stamp;
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || !Number.isInteger(number) || calendarDay(number) !== value) {
      throw new InputError(400, "Report dates must be valid UTC dates in YYYY-MM-DD format");
    }
    return number;
  }
  function parseInteger(value, fallback, minimum, maximum) {
    if (value === undefined) return fallback;
    if (!/^(0|[1-9][0-9]{0,5})$/u.test(value) || Number(value) < minimum || Number(value) > maximum) {
      throw new InputError(400, "Report pagination is outside the supported range");
    }
    return Number(value);
  }
  const from = parseDay(values.from, today - retentionDays + 1);
  const to = parseDay(values.to, today);
  const group = values.group ?? "day";
  if (to < from || to - from >= 90 || to > today) throw new InputError(400, "Select up to 90 UTC days ending today or earlier");
  if (!reportGroups.includes(group) || (values.event !== undefined && !label.test(values.event))) {
    throw new InputError(400, "Unsupported report group or event filter");
  }
  if ((values.campaign !== undefined && !label.test(values.campaign)) ||
      (values.path !== undefined && (values.path.length > 200 || !href.test(values.path)))) {
    throw new InputError(400, "Unsupported campaign or path filter");
  }
  if (values.referrer !== undefined && (values.referrer.length > 100 || !domain.test(values.referrer))) {
    throw new InputError(400, "Unsupported referrer filter");
  }
  if (values.fill_days !== undefined && (!["true", "false"].includes(values.fill_days) || group !== "day")) {
    throw new InputError(400, "fill_days must be true or false and requires day grouping");
  }
  return { from, to, group, event: values.event ?? null, campaign: values.campaign ?? null, path: values.path ?? null,
    referrer: values.referrer ?? null, fillDays: values.fill_days === "true",
    limit: parseInteger(values.limit, 25, 1, 100), offset: parseInteger(values.offset, 0, 0, 100000) };
}

export function analyticsServer({
  siteOrigin, adminBearer, reportBearer, databasePath = ".data/analytics.db", retentionDays = 30,
  allowedPaths = ["/"], allowedEvents = ["page_view"], allowedCampaigns = [], allowedReferrers = [],
  acceptedPerMinute = 120, now = Date.now,
} = {}) {
  const site = new URL(siteOrigin);
  if (!["http:", "https:"].includes(site.protocol) || site.username || site.password || site.origin !== siteOrigin || !site.hostname) throw new Error("Invalid public site origin");
  if (site.protocol === "http:" && !["127.0.0.1", "[::1]", "localhost"].includes(site.hostname)) throw new Error("Use HTTPS for a non-local site origin");
  if (typeof adminBearer !== "string" || adminBearer.length < 32) throw new Error("Configure an analytics administration bearer");
  if (reportBearer !== undefined && (typeof reportBearer !== "string" || reportBearer.length < 32 || reportBearer === adminBearer)) {
    throw new Error("Configure a distinct analytics reporting bearer with at least 32 characters");
  }
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 90) throw new Error("Retention must be 1 to 90 days");
  if (!Number.isInteger(acceptedPerMinute) || acceptedPerMinute < 1 || acceptedPerMinute > 1000) throw new Error("Invalid analytics quota");
  const paths = setOf(allowedPaths, 100, value => value.length <= 200 && href.test(value), "allowed paths");
  const events = setOf(allowedEvents, 10, value => label.test(value), "allowed events");
  const campaigns = setOf(allowedCampaigns, 20, value => label.test(value), "allowed campaigns");
  const referrers = setOf(allowedReferrers, 20, value => value.length <= 100 && domain.test(value), "allowed referrers");
  if (!paths.size || !events.size) throw new Error("Configure at least one path and event");
  if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  db.exec(`CREATE TABLE IF NOT EXISTS daily (
    day INTEGER NOT NULL, event TEXT NOT NULL, path TEXT NOT NULL, campaign TEXT NOT NULL,
    referrer TEXT NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (day,event,path,campaign,referrer)
  ) STRICT, WITHOUT ROWID;`);
  const prune = db.prepare("DELETE FROM daily WHERE day < ?");
  const add = db.prepare(`INSERT INTO daily
    SELECT ?1,?2,?3,?4,?5,1
    WHERE EXISTS (SELECT 1 FROM daily WHERE day=?1 AND event=?2 AND path=?3 AND campaign=?4 AND referrer=?5)
       OR (SELECT COUNT(*) FROM daily WHERE day=?1) < 1000
    ON CONFLICT(day,event,path,campaign,referrer) DO UPDATE SET count=count+1`);
  const report = db.prepare("SELECT * FROM daily ORDER BY day DESC, count DESC, event, path, campaign, referrer LIMIT 201");
  const reportFilter = "WHERE day BETWEEN ? AND ? AND (? IS NULL OR event = ?) AND (? IS NULL OR campaign = ?) AND (? IS NULL OR path = ?) AND (? IS NULL OR referrer = ?)";
  const reportTotal = db.prepare(`SELECT COALESCE(SUM(count), 0) AS total FROM daily ${reportFilter}`);
  const breakdowns = new Map(reportGroups.map(group => [group, db.prepare(`
    SELECT ${group} AS value, SUM(count) AS count FROM daily ${reportFilter}
    GROUP BY ${group} ORDER BY ${group === "day" ? "value DESC" : "count DESC, value ASC"} LIMIT ? OFFSET ?
  `)]));
  const retainedValues = new Map(reportGroups.filter(group => group !== "day").map(group => [group, db.prepare(
    `SELECT 1 AS present FROM daily WHERE day BETWEEN ? AND ? AND ${group}=? LIMIT 1`
  )]));
  const admin = hash("Bearer " + adminBearer);
  const reporter = reportBearer === undefined ? null : hash("Bearer " + reportBearer);
  let minute = 0;
  let accepted = 0;
  const day = () => Math.floor(now() / stamp);
  const pruneExpired = (today = day()) => prune.run(today - retentionDays + 1);
  pruneExpired();
  let sweepFailed = false;
  const sweep = setInterval(() => {
    try {
      pruneExpired();
      sweepFailed = false;
    } catch {
      if (!sweepFailed) process.emitWarning("Analytics retention sweep failed and will retry.", { code: "ANALYTICS_RETENTION" });
      sweepFailed = true;
    }
  }, 3_600_000).unref();
  const server = createServer({ requestTimeout: 6000, headersTimeout: 4000, maxHeaderSize: 8192 }, async (request, reply) => {
    try {
      const path = request.url ?? "";
      if (request.method === "GET" && dashboard.has(path)) return dashboardResponse(reply, dashboard.get(path));
      if (request.method === "GET" && path === "/health") return response(reply, 200, { ready: true });
      if (request.method === "POST" && path === "/v1/events") {
        if (request.headers.origin !== site.origin || request.headers["sec-gpc"] === "1" || request.headers.dnt === "1") {
          return response(reply, 403, { error: "Collection is unavailable for this request" });
        }
        const current = Math.floor(now() / 60_000);
        if (minute !== current) { minute = current; accepted = 0; }
        if (accepted >= acceptedPerMinute) return response(reply, 429, { error: "Analytics quota reached" });
        accepted += 1;
        const input = await requestJSON(request);
        if (!events.has(input.event) || !paths.has(input.path) ||
            typeof (input.campaign ?? "") !== "string" || typeof (input.referrer ?? "") !== "string") {
          throw new InputError(422, "Untracked event or path");
        }
        const today = day();
        const values = [today, input.event, input.path,
          campaigns.has(input.campaign) ? input.campaign : "", referrers.has(input.referrer) ? input.referrer : ""];
        pruneExpired(today);
        const [date, event, pathname, campaign, referrer] = values;
        if (!add.run({ "?1": date, "?2": event, "?3": pathname, "?4": campaign, "?5": referrer }).changes) {
          return response(reply, 429, { error: "Daily analytics dimensions exceeded" });
        }
        return response(reply, 204);
      }
      const reportPath = path.split("?", 1)[0];
      if (request.method === "GET" && ["/v1/report", "/v1/report/breakdown"].includes(reportPath)) {
        const credential = hash(request.headers.authorization ?? "");
        if (request.headers.origin || !(timingSafeEqual(credential, admin) || (reporter && timingSafeEqual(credential, reporter)))) {
          return response(reply, 401, { error: "Analytics administration bearer is required" });
        }
        const today = day();
        pruneExpired(today);
        if (reportPath === "/v1/report/breakdown") {
          const { from, to, group, event, campaign, path: pagePath, referrer, fillDays, offset, limit } = parseReport(new URL(path, site).searchParams, today, retentionDays);
          const dimensions = [["event", event, events], ["campaign", campaign, campaigns],
            ["path", pagePath, paths], ["referrer", referrer, referrers]];
          for (const [dimension, value, configured] of dimensions) {
            if (value && !configured.has(value) && !retainedValues.get(dimension).get(from, to, value)) {
              throw new InputError(422, "Report filter is neither configured nor present in the selected retained dates");
            }
          }
          const available = today - retentionDays + 1;
          const filters = [from, to, event, event, campaign, campaign, pagePath, pagePath, referrer, referrer];
          let rows;
          if (fillDays) {
            const existing = new Map(breakdowns.get("day").all(...filters, 90, 0).map(row => [row.value, row.count]));
            rows = [];
            const start = Math.max(from, available);
            for (let value = to - offset; value >= start && rows.length <= limit; value--) {
              rows.push({ value, count: existing.get(value) ?? 0 });
            }
          } else rows = breakdowns.get(group).all(...filters, limit + 1, offset);
          const { total } = reportTotal.get(...filters);
          return response(reply, 200, { from: calendarDay(from), to: calendarDay(to), group, total,
            available_from: calendarDay(available),
            filters: { ...(event ? { event } : {}), ...(campaign ? { campaign } : {}), ...(pagePath ? { path: pagePath } : {}),
              ...(referrer ? { referrer } : {}) },
            rows: rows.slice(0, limit).map(row => ({ value: group === "day" ? calendarDay(row.value) : row.value, count: row.count })),
            ...(rows.length > limit ? { next_offset: offset + limit } : {}),
          });
        }
        if (path !== reportPath) return response(reply, 400, { error: "Use the breakdown endpoint for report parameters" });
        const rows = report.all().map(row => ({ ...row, day: calendarDay(row.day) }));
        return response(reply, 200, { rows: rows.slice(0, 200), truncated: rows.length > 200 });
      }
      return response(reply, 404, { error: "Unknown analytics route" });
    } catch (error) {
      if (reply.destroyed) return;
      if (error.status === 413) reply.setHeader("connection", "close");
      return response(reply, error instanceof InputError ? error.status : 503,
        { error: error instanceof InputError ? error.message : "Analytics is unavailable" });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => {
    clearInterval(sweep);
    db.close();
  });
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const list = (name, defaults = "") => (process.env[name] ?? defaults).split(",").map(value => value.trim()).filter(Boolean);
  const server = analyticsServer({
    siteOrigin: process.env.ANALYTICS_SITE_ORIGIN, adminBearer: process.env.ANALYTICS_ADMIN_BEARER,
    reportBearer: process.env.ANALYTICS_REPORT_BEARER,
    databasePath: process.env.ANALYTICS_DB, retentionDays: Number(process.env.ANALYTICS_RETENTION_DAYS ?? 30),
    allowedPaths: list("ANALYTICS_PATHS", "/"), allowedEvents: list("ANALYTICS_EVENTS", "page_view"),
    allowedCampaigns: list("ANALYTICS_CAMPAIGNS"), allowedReferrers: list("ANALYTICS_REFERRERS"),
  });
  const host = process.env.ANALYTICS_HOST ?? "127.0.0.1";
  const port = Number(process.env.ANALYTICS_PORT ?? 4326);
  server.listen(port, host, () => console.log(`Analytics listening on ${host}:${server.address().port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close());
}
