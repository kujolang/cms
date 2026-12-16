import { open } from "node:fs/promises";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { assertShape, FormError, formDefinition, keyPattern, normalizedValues, statusValues } from "./form.mjs";

const BODY_LIMIT = 32 * 1024;
const WINDOW = 60_000;
const REQUESTS_PER_CLIENT = 20;
const MAX_RATE_CLIENTS = 2048;
const templates = JSON.parse(readFileSync(new URL("../fixtures/templates.json", import.meta.url), "utf8"));
const assets = new Map([
  ["/assets/forms.mjs", ["browser.mjs", "text/javascript; charset=utf-8"]],
  ["/assets/form.mjs", ["form.mjs", "text/javascript; charset=utf-8"]],
  ["/assets/forms.css", ["forms.css", "text/css; charset=utf-8"]],
].map(([path, [name, type]]) => [path, { bytes: readFileSync(new URL(name, import.meta.url)), type }]));
const page = readFileSync(new URL("./index.html", import.meta.url));
const hash = (value) => createHash("sha256").update(value).digest();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function leadProjection(mapping) {
  const result = new Map();
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || Object.keys(mapping).length > 50) throw new Error("Invalid lead projection");
  for (const [form, revisions] of Object.entries(mapping)) {
    if (!keyPattern.test(form) || !revisions || typeof revisions !== "object" || Array.isArray(revisions) || Object.keys(revisions).length > 20) throw new Error("Invalid lead projection form");
    for (const [revision, fields] of Object.entries(revisions)) {
      if (!/^[1-9][0-9]{0,7}$/.test(revision)) throw new Error("Invalid lead projection revision");
      assertShape(fields, ["name", "email", "message", "consent", "consent_version"]);
      const names = ["name", "email", "message", "consent"].map(key => fields[key]);
      if (names.some(key => typeof key !== "string" || !keyPattern.test(key)) ||
          new Set(names).size !== names.length || !keyPattern.test(fields.consent_version ?? "")) throw new Error("Invalid lead projection fields");
      result.set(form + "@" + revision, fields);
    }
  }
  return result;
}

function newsletterProjection(mapping) {
  const result = new Map();
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || Object.keys(mapping).length > 50) throw new Error("Invalid newsletter projection");
  for (const [form, revisions] of Object.entries(mapping)) {
    if (!keyPattern.test(form) || !revisions || typeof revisions !== "object" || Array.isArray(revisions) || Object.keys(revisions).length > 20) {
      throw new Error("Invalid newsletter projection form");
    }
    for (const [revision, fields] of Object.entries(revisions)) {
      if (!/^[1-9][0-9]{0,7}$/.test(revision)) throw new Error("Invalid newsletter projection revision");
      assertShape(fields, ["email", "consent", "consent_version", "segment"]);
      if (![fields.email, fields.consent, fields.consent_version, fields.segment].every(value => typeof value === "string" && keyPattern.test(value)) ||
          fields.email === fields.consent) throw new Error("Invalid newsletter projection fields");
      result.set(form + "@" + revision, fields);
    }
  }
  return result;
}

function send(response, status, data, { type = "application/json; charset=utf-8", ancestors = "'none'", ...headers } = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  response.writeHead(status, {
    "content-type": type, "content-length": bytes.length, "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors " + ancestors,
    ...headers,
  }).end(bytes);
}

async function requestBody(request) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new FormError("Send application/json.", 415);
  }
  if (Number(request.headers["content-length"]) > BODY_LIMIT) throw new FormError("Request is too large.", 413);
  let total = 0;
  const chunks = [];
  for await (const bytes of request.iterator({ destroyOnReturn: false })) {
    total += bytes.byteLength;
    if (total > BODY_LIMIT) throw new FormError("Request is too large.", 413);
    chunks.push(bytes);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new FormError("Send valid UTF-8 JSON."); }
}

function openStore(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const existing = lstatSync(path);
  if (!existing.isFile() || existing.uid !== process.getuid() || (existing.mode & 0o077)) {
    throw new Error("Forms Builder requires a private SQLite file owned by the service user (mode 0600).");
  }
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS forms (key TEXT PRIMARY KEY, revision INTEGER NOT NULL, definition TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS form_revisions (
      key TEXT NOT NULL REFERENCES forms(key), revision INTEGER NOT NULL, definition TEXT NOT NULL,
      PRIMARY KEY (key, revision)
    );
    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY, key TEXT NOT NULL, revision INTEGER NOT NULL, values_json TEXT NOT NULL,
      status TEXT NOT NULL, notification TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY (key, revision) REFERENCES form_revisions(key, revision)
    );
    CREATE INDEX IF NOT EXISTS submission_created ON submissions(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS submission_retention ON submissions(status, created_at);
    CREATE INDEX IF NOT EXISTS submission_overview ON submissions(key, status, notification);
  `);
  return database;
}

function validOrigin(value) {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) throw new Error("Forms requires a bare HTTP(S) public origin.");
  return url.origin;
}

export function createFormsServer({
  origin, embedOrigin, adminBearer, databasePath, notificationUrl, notificationKey, retentionDays = 90, fetchImpl = fetch, now = () => Date.now(),
  integrationBearer, integrationProjection = {}, newsletterBearer, newsletterMapping = {}, reportingBearer,
}) {
  const allowedOrigin = validOrigin(origin);
  const parent = embedOrigin ? validOrigin(embedOrigin) : undefined;
  if (parent && (!parent.startsWith("https://") || parent.includes("*") || parent !== embedOrigin)) {
    throw new Error("Use one exact HTTPS embed origin without a trailing slash");
  }
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) throw new Error("Retention must be 1–365 days.");
  if (!/^[A-Za-z0-9._~-]{32,200}$/.test(adminBearer ?? "")) throw new Error("Set a private Forms Builder administration bearer (32+ characters).");
  if (notificationUrl) {
    const url = new URL(notificationUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.hash ||
        typeof notificationKey !== "string" || notificationKey.length < 32 || notificationKey === adminBearer) {
      throw new Error("Notifications require an approved HTTPS URL and a separate signing key of at least 32 characters.");
    }
  }
  const tokenDigest = hash("Bearer " + adminBearer);
  const projection = leadProjection(integrationProjection);
  if (projection.size && (!/^[A-Za-z0-9._~-]{32,200}$/.test(integrationBearer ?? "") ||
      integrationBearer === adminBearer || integrationBearer === notificationKey)) {
    throw new Error("Configure a dedicated lead projection bearer");
  }
  const leadDigest = projection.size ? hash("Bearer " + integrationBearer) : null;
  const newsletter = newsletterProjection(newsletterMapping);
  if (newsletter.size && (!/^[A-Za-z0-9._~-]{32,200}$/.test(newsletterBearer ?? "") ||
      [adminBearer, notificationKey, integrationBearer].includes(newsletterBearer))) throw new Error("Configure a dedicated newsletter projection bearer");
  const newsletterDigest = newsletter.size ? hash("Bearer " + newsletterBearer) : null;
  if (reportingBearer !== undefined && (typeof reportingBearer !== "string" ||
      !/^[A-Za-z0-9._~-]{32,200}$/.test(reportingBearer) ||
      [adminBearer, notificationKey, integrationBearer, newsletterBearer].includes(reportingBearer))) {
    throw new Error("Configure a dedicated Forms Builder reporting bearer.");
  }
  const reportingDigest = reportingBearer && hash("Bearer " + reportingBearer);
  const database = openStore(resolve(databasePath));
  const sql = Object.fromEntries(Object.entries({
    form: "SELECT revision, definition FROM forms WHERE key = ?",
    list: "SELECT key, revision, definition FROM forms ORDER BY key LIMIT 100",
    save: "INSERT INTO forms(key,revision,definition) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, definition=excluded.definition",
    snapshot: "INSERT INTO form_revisions(key,revision,definition) VALUES(?,?,?)",
    revision: "SELECT definition FROM form_revisions WHERE key=? AND revision=?",
    insert: "INSERT INTO submissions VALUES(?,?,?,?,?,?,?)",
    summaries: "SELECT (SELECT COUNT(*) FROM forms) AS forms, (SELECT COUNT(*) FROM submissions WHERE status='new') AS pending",
    overview: `SELECT f.key, f.revision, json_extract(f.definition, '$.published') AS published,
      COUNT(s.key) AS submissions,
      COUNT(CASE WHEN s.status = 'new' THEN 1 END) AS pending,
      COUNT(CASE WHEN s.notification = 'failed' THEN 1 END) AS notification_failures
      FROM forms f LEFT JOIN submissions s ON s.key = f.key GROUP BY f.key ORDER BY f.key LIMIT 100`,
    inbox: `SELECT * FROM submissions WHERE (?='' OR key=?) AND (?='' OR status=?)
      AND (? IS NULL OR notification=?) AND (? IS NULL OR revision=?)
      AND (? IS NULL OR created_at>=?) AND (? IS NULL OR created_at<?)
      ORDER BY created_at DESC,id DESC LIMIT 26 OFFSET ?`,
    moderate: "UPDATE submissions SET status=? WHERE id=?",
    notification: "SELECT id,key,revision,notification,created_at FROM submissions WHERE id=?",
    project: "SELECT key,revision,status,values_json,created_at FROM submissions WHERE id=?",
    delivery: "UPDATE submissions SET notification=? WHERE id=? AND notification<>'sent'",
    expiring: "SELECT COUNT(*) AS count FROM submissions WHERE status IN ('spam', 'archived') AND created_at < ?",
    expire: "DELETE FROM submissions WHERE status IN ('spam', 'archived') AND created_at < ?",

  }).map(([name, statement]) => [name, database.prepare(statement)]));
  const limits = new Map();
  const pending = new Map();
  const shutdown = new AbortController();
  let closing = false;
  let stop;

  function admit(ip) {
    const time = now();
    const existing = limits.get(ip);
    while (limits.size && limits.values().next().value.until <= time) limits.delete(limits.keys().next().value);
    const bucket = existing && existing.until > time ? existing : { count: 0, until: time + WINDOW };
    if (!limits.has(ip) && limits.size >= MAX_RATE_CLIENTS) return false;
    limits.set(ip, bucket);
    return ++bucket.count <= REQUESTS_PER_CLIENT;
  }

  function notify(id) {
    if (!notificationUrl || closing || pending.size >= 8 || pending.has(id)) return false;
    const row = sql.notification.get(id);
    if (!row || row.notification === "sent") return false;
    const body = JSON.stringify({
      event: "forms.submitted", data: { id: row.id, form_key: row.key, revision: row.revision, created_at: row.created_at },
    });
    const delivery = (async () => {
      let outcome = "failed";
      try {
        const response = await fetchImpl(notificationUrl, {
          method: "POST", body, redirect: "error",
          headers: {
            "content-type": "application/json",
            "idempotency-key": row.id,
            "x-kujo-signature": "sha256=" + createHmac("sha256", notificationKey).update(body).digest("hex"),
          },
          signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(4000)]),
        });
        if (response.ok) outcome = "sent";
        void response.body?.cancel().catch(() => {});
      } catch { /* persisted delivery status is available to the operator */ }
      sql.delivery.run(outcome, row.id);
    })();
    pending.set(id, delivery);
    void delivery.finally(() => pending.delete(id)).catch(() => {});
    return true;
  }

  function definitionAt(key, authorized = false) {
    const row = sql.form.get(key);
    if (!row) throw new FormError("Form not found.", 404);
    const definition = JSON.parse(row.definition);
    if (!authorized && !definition.published) throw new FormError("Form not found.", 404);
    return { key, revision: row.revision, ...definition };
  }

  async function handle(request, response) {
    const raw = request.url ?? "";
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.length > 2048) {
      throw new FormError("Invalid request path.");
    }
    const { pathname, searchParams } = new URL(raw, allowedOrigin);
    const { method } = request;
    if (method === "GET" && pathname === "/health") {
      database.prepare("SELECT 1").get();
      return send(response, 200, { ready: true, service: "forms_builder" });
    }
    if (method === "GET" && assets.has(pathname)) {
      const { bytes, type } = assets.get(pathname);
      return send(response, 200, bytes, { type });
    }
    const publicMatch = /^\/forms\/([a-z][a-z0-9_-]{1,47})$/.exec(pathname);
    if (method === "GET" && (publicMatch || pathname === "/admin")) {
      if (publicMatch) definitionAt(publicMatch[1]);
      return send(response, 200, page, { type: "text/html; charset=utf-8",
        ...(publicMatch && parent ? { ancestors: parent } : {}) });
    }
    const publicApi = /^\/v1\/forms\/([a-z][a-z0-9_-]{1,47})(\/submissions)?$/.exec(pathname);
    if (publicApi && method === "GET" && !publicApi[2]) return send(response, 200, definitionAt(publicApi[1]));
    if (request.headers.origin && request.headers.origin !== allowedOrigin) throw new FormError("Origin is not allowed.", 403);
    if (publicApi && method === "POST" && publicApi[2]) {
      if (!admit(request.socket.remoteAddress ?? "unknown")) {
        return send(response, 429, { error: "Please wait before submitting again." }, { "retry-after": "60" });
      }
      const body = await requestBody(request);
      assertShape(body, ["revision", "values", "website"]);
      if (typeof body.website !== "string" || body.website.length > 200) throw new FormError("Invalid form request.");
      if (body.website) return send(response, 202, { accepted: true });
      const form = definitionAt(publicApi[1]);
      if (form.revision !== body.revision) throw new FormError("The form changed. Reload and try again.", 409);
      const values = normalizedValues(form, body.values);
      const id = randomUUID();
      sql.insert.run(id, form.key, form.revision, JSON.stringify(values), "new", notificationUrl ? "pending" : "off", new Date(now()).toISOString());
      notify(id);
      return send(response, 202, { accepted: true });
    }
    const leadRequest = method === "GET" && /^\/v1\/integrations\/leads\/([a-f0-9-]{36})$/.exec(pathname);
    if (leadRequest) {
      if (!leadDigest || request.headers.origin || !timingSafeEqual(hash(request.headers.authorization ?? ""), leadDigest)) {
        return send(response, 401, { error: "Lead projection credentials required." });
      }
      const id = leadRequest[1];
      if (!uuid.test(id)) throw new FormError("Submission not found.", 404);
      const row = sql.project.get(id);
      const fields = row && projection.get(row.key + "@" + row.revision);
      if (!fields || !["new", "reviewed"].includes(row.status)) throw new FormError("Submission not found.", 404);
      const values = JSON.parse(row.values_json);
      if (values[fields.consent] !== true) throw new FormError("Submission is not eligible for lead intake.", 404);
      for (const name of ["name", "email", "message"]) {
        if (typeof values[fields[name]] !== "string" || !values[fields[name]].trim()) {
          throw new FormError("Submission is not eligible for lead intake.", 404);
        }
      }
      return send(response, 200, {
        request_id: id, name: values[fields.name], email: values[fields.email], message: values[fields.message],
        consent: true, consent_version: fields.consent_version, source: row.key,
      });
    }
    const newsletterRequest = method === "GET" && /^\/v1\/integrations\/newsletter\/([a-f0-9-]{36})$/.exec(pathname);
    if (newsletterRequest) {
      if (!newsletterDigest || request.headers.origin || !timingSafeEqual(hash(request.headers.authorization ?? ""), newsletterDigest)) {
        return send(response, 401, { error: "Newsletter projection credentials required." });
      }
      const id = newsletterRequest[1];
      const row = uuid.test(id) && sql.project.get(id);
      const fields = row && newsletter.get(row.key + "@" + row.revision);
      if (!fields || !["new", "reviewed"].includes(row.status)) throw new FormError("Submission was not found.", 404);
      const values = JSON.parse(row.values_json);
      if (values[fields.consent] !== true || typeof values[fields.email] !== "string" || !values[fields.email].trim()) {
        throw new FormError("Submission was not found.", 404);
      }
      return send(response, 200, { id, form_key: row.key, revision: row.revision, created_at: row.created_at,
        email: values[fields.email], consent: true, consent_version: fields.consent_version, segment: fields.segment });
    }
    if (!pathname.startsWith("/v1/admin/")) throw new FormError("Route not found.", 404);
    const suppliedDigest = hash(request.headers.authorization ?? "");
    const readsReport = method === "GET" && ["/v1/admin/summary", "/v1/admin/overview"].includes(pathname);
    if (!timingSafeEqual(suppliedDigest, tokenDigest) &&
        !(readsReport && reportingDigest && timingSafeEqual(suppliedDigest, reportingDigest))) {
      return send(response, 401, { error: "Administration credentials required." }, { "www-authenticate": "Bearer" });
    }
    if (method === "GET" && pathname === "/v1/admin/summary") return send(response, 200, sql.summaries.get());
    if (method === "GET" && pathname === "/v1/admin/overview") {
      const items = sql.overview.all().map((row) => ({ ...row, published: row.published === 1 }));
      return send(response, 200, { items });
    }
    if (method === "GET" && pathname === "/v1/admin/templates") return send(response, 200, { items: templates });
    if (method === "GET" && pathname === "/v1/admin/forms") {
      return send(response, 200, { items: sql.list.all().map((row) => ({ key: row.key, revision: row.revision, ...JSON.parse(row.definition) })) });
    }
    const versionPath = /^\/v1\/admin\/forms\/([a-z][a-z0-9_-]{1,47})\/revisions\/([1-9][0-9]{0,14})$/u.exec(pathname);
    if (method === "GET" && versionPath) {
      const [, key, version] = versionPath;
      const revision = Number(version);
      const row = sql.revision.get(key, revision);
      if (!row) throw new FormError("Form revision not found.", 404);
      return send(response, 200, { key, revision, ...JSON.parse(row.definition) });
    }
    if (method === "POST" && pathname === "/v1/admin/forms") {
      const body = await requestBody(request);
      assertShape(body, ["key", "revision", "definition"]);
      if (typeof body.key !== "string" || !keyPattern.test(body.key) || !Number.isInteger(body.revision) || body.revision < 0) {
        throw new FormError("A valid form key and revision are required.");
      }
      const definition = formDefinition(body.definition);
      database.exec("BEGIN IMMEDIATE");
      let revision;
      try {
        const existing = sql.form.get(body.key);
        if ((existing?.revision ?? 0) !== body.revision) throw new FormError("The form changed. Reload before saving again.", 409);
        if (!existing && sql.summaries.get().forms >= 100) throw new FormError("The site has reached its 100-form limit.", 409);
        revision = body.revision + 1;
        const encoded = JSON.stringify(definition);
        sql.save.run(body.key, revision, encoded);
        sql.snapshot.run(body.key, revision, encoded);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
      return send(response, 200, { key: body.key, revision, ...definition });
    }
    if (method === "GET" && pathname === "/v1/admin/inbox") {
      const key = searchParams.get("form") ?? "";
      const status = searchParams.get("status") ?? "";
      const rawOffset = searchParams.get("offset") ?? "0";
      const offset = Number(rawOffset);
      if (key && !keyPattern.test(key) || status && !statusValues.includes(status) || !/^\d{1,5}$/u.test(rawOffset) || offset > 10_000) {
        throw new FormError("Invalid inbox filters.");
      }
      const filters = Object.fromEntries(searchParams);
      if (Object.keys(filters).length !== searchParams.size ||
          Object.keys(filters).some(name => !["form", "status", "offset", "notification", "revision", "from", "before"].includes(name))) {
        throw new FormError("Use each supported inbox filter at most once.");
      }
      const { notification = null, from = null, before = null } = filters;
      const revision = filters.revision === undefined ? null : Number(filters.revision);
      const canonical = value => value === null || (Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
      if ((notification !== null && !["off", "pending", "sent", "failed"].includes(notification)) ||
          (revision !== null && !/^[1-9][0-9]{0,14}$/u.test(filters.revision)) ||
          !canonical(from) || !canonical(before) || (from !== null && before !== null && from >= before)) {
        throw new FormError("Invalid inbox filters.");
      }
      const rows = sql.inbox.all(key, key, status, status, notification, notification, revision, revision, from, from, before, before, offset);
      const items = rows.slice(0, 25).map(({ values_json, ...row }) => ({ ...row, values: JSON.parse(values_json) }));
      const next = rows.length === 26 ? offset + 25 : null;
      return send(response, 200, { items, next_offset: next !== null && next <= 10000 ? next : null,
        ...(next !== null && next > 10000 && { truncated: true }) });
    }
    if (method === "POST" && pathname === "/v1/admin/prune") {
      const body = await requestBody(request);
      assertShape(body, ["apply"]);
      if (typeof body.apply !== "boolean") throw new FormError("Choose whether to apply the retention policy.");
      const before = new Date(now() - retentionDays * 86_400_000).toISOString();
      const count = body.apply ? sql.expire.run(before).changes : sql.expiring.get(before).count;
      return send(response, 200, { applied: body.apply, count, before });
    }
    const item = /^\/v1\/admin\/inbox\/([a-f0-9-]{36})(\/notify)?$/.exec(pathname);
    if (method === "POST" && item) {
      if (item[2]) {
        assertShape(await requestBody(request), []);
        const accepted = pending.has(item[1]) || notify(item[1]);
        return send(response, accepted ? 202 : 409, { accepted });
      }
      const body = await requestBody(request);
      assertShape(body, ["status"]);
      if (!statusValues.includes(body.status)) throw new FormError("Invalid moderation status.");
      if (!sql.moderate.run(body.status, item[1]).changes) throw new FormError("Submission not found.", 404);
      return send(response, 200, { status: body.status });
    }
    throw new FormError("Route not found.", 404);
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
    void handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      send(response, error.status ?? 500, {
        error: error instanceof FormError ? error.message : "Forms Builder could not complete the request.",
        ...(error instanceof FormError && error.field ? { field: error.field } : {}),
      }, error.status === 413 ? { connection: "close" } : {});
    });
  });
  server.maxConnections = 128;
  return {
    server,
    close() {
      if (!stop) {
        closing = true;
        shutdown.abort();
        stop = (async () => {
          await new Promise((done) => server.close(done));
          await Promise.allSettled(pending.values());
          database.close();
        })();
      }
      return stop;
    },
  };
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
  const app = createFormsServer({
    embedOrigin: process.env.FORMS_EMBED_ORIGIN,
    origin: process.env.FORMS_ORIGIN ?? "http://127.0.0.1:4332",
    adminBearer: process.env.FORMS_ADMIN_BEARER,
    reportingBearer: process.env.FORMS_REPORTING_BEARER,
    databasePath: process.env.FORMS_DB_PATH ?? ".data/forms.sqlite",
    notificationUrl: process.env.FORMS_NOTIFY_URL,
    notificationKey: process.env.FORMS_NOTIFY_KEY,
    integrationBearer: process.env.FORMS_INTEGRATION_BEARER,
    integrationProjection: process.env.FORMS_LEAD_PROJECTION_FILE
      ? await loadConfiguration(process.env.FORMS_LEAD_PROJECTION_FILE) : {},
    newsletterBearer: process.env.FORMS_NEWSLETTER_BEARER,
    newsletterMapping: process.env.FORMS_NEWSLETTER_PROJECTION_FILE
      ? await loadConfiguration(process.env.FORMS_NEWSLETTER_PROJECTION_FILE) : {},
    retentionDays: Number(process.env.FORMS_RETENTION_DAYS ?? 90),
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.FORMS_PORT ?? 4332), process.env.FORMS_HOST ?? "127.0.0.1", () => {
    console.log("Forms Builder is listening on port " + app.server.address().port);
  });
}
