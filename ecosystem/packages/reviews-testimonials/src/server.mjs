import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { adminPage, notFound, publicPage } from "./views.mjs";

const slug = /^[a-z][a-z0-9_-]{1,47}$/;
const secret = /^[a-zA-Z0-9._~-]{32,200}$/;
const states = ["pending", "approved", "rejected", "spam"];
const hash = (value) => createHash("sha256").update(value).digest();
const assets = new Map([
  ["/assets/reviews.css", ["reviews.css", "text/css; charset=utf-8"]],
  ["/assets/reviews.mjs", ["browser.mjs", "text/javascript; charset=utf-8"]],
].map(([path, [file, type]]) => [path, { data: readFileSync(new URL(file, import.meta.url)), type }]));

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function shape(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new InputError("The request contains unsupported fields.");
  }
}

function text(value, min, max, field) {
  if (typeof value !== "string" || value.length > max || value.trim().length < min || value.includes("\0")) {
    throw new InputError(`${field} must contain ${min}–${max} characters.`, 422);
  }
  return value.trim();
}

async function parse(request) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new InputError("Send application/json.", 415);
  const limit = 8192;
  if (Number(request.headers["content-length"]) > limit) throw new InputError("Request too large.", 413);
  let length = 0;
  const chunks = [];
  for await (const bytes of request.iterator({ destroyOnReturn: false })) {
    length += bytes.length;
    if (length > limit) throw new InputError("Request too large.", 413);
    chunks.push(bytes);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new InputError("Send valid UTF-8 JSON."); }
}

function send(response, status, data, mime = "application/json; charset=utf-8", headers = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
  response.writeHead(status, {
    "content-type": mime, "content-length": bytes.length, "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    ...headers,
  }).end(bytes);
}

function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077)) {
    throw new Error("Reviews requires a private SQLite file owned by the service user.");
  }
  const database = new DatabaseSync(path);
  if (database.prepare("PRAGMA user_version").get().user_version > 1) {
    database.close();
    throw new Error("The review database requires a newer runtime.");
  }
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS collections (key TEXT PRIMARY KEY, label TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS collection_appearance (
      key TEXT PRIMARY KEY REFERENCES collections(key), revision INTEGER NOT NULL,
      palette TEXT NOT NULL, layout TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, collection TEXT NOT NULL REFERENCES collections(key), author TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      consent INTEGER NOT NULL, testimonial INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
      evidence TEXT UNIQUE, issuer TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reviews_public ON reviews(collection,status,testimonial,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS moderation (
      sequence INTEGER PRIMARY KEY, review_id TEXT NOT NULL REFERENCES reviews(id),
      prior_status TEXT NOT NULL, status TEXT NOT NULL, testimonial INTEGER NOT NULL, changed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS moderation_review ON moderation(review_id,sequence DESC);
    PRAGMA user_version = 1;
  `);
  return database;
}

function collectionView(row, operator = false) {
  return { key: row.key, label: row.label,
    ...(row.revision !== null && row.revision !== undefined && { appearance: { palette: row.palette, layout: row.layout } }),
    ...(operator && { appearance_revision: row.revision ?? 0 }),
  };
}

function origin(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.hash || url.search) {
    throw new Error("Set the public Reviews origin without credentials or a path.");
  }
  return url.origin;
}

function projection(row) {
  const { author, title, body, rating, created_at } = row;
  return { author, title, body, rating, created_at, verified: Boolean(row.evidence) };
}

export function createReviewsServer({
  publicOrigin, adminBearer, databasePath, evidenceUrl, evidenceBearer, fetchImpl = fetch, now = Date.now,
}) {
  const sameOrigin = origin(publicOrigin);
  if (!secret.test(adminBearer ?? "")) throw new Error("Set a private review administration bearer of 32–200 characters.");
  if (evidenceBearer && !evidenceUrl) throw new Error("Set an HTTPS evidence endpoint for the configured credential.");
  const endpoint = evidenceUrl ? new URL(evidenceUrl) : null;
  if (endpoint && (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash ||
      endpoint.search || !secret.test(evidenceBearer ?? "") || evidenceBearer === adminBearer)) {
    throw new Error("Evidence requires a trusted HTTPS endpoint and a separate private bearer.");
  }
  const authorization = hash("Bearer " + adminBearer);
  const database = openDatabase(resolve(databasePath));
  const sql = Object.fromEntries(Object.entries({
    insertCollection: "INSERT INTO collections(key,label) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
    collection: "SELECT c.key, c.label, a.revision, a.palette, a.layout FROM collections c LEFT JOIN collection_appearance a ON a.key=c.key WHERE c.key=?",
    collections: "SELECT c.key, c.label, a.revision, a.palette, a.layout FROM collections c LEFT JOIN collection_appearance a ON a.key=c.key ORDER BY c.key LIMIT 100",
    startAppearance: "INSERT INTO collection_appearance(key,revision,palette,layout) VALUES(?,1,?,?) ON CONFLICT(key) DO NOTHING",
    updateAppearance: "UPDATE collection_appearance SET revision=revision+1,palette=?,layout=? WHERE key=? AND revision=?",

    write: "INSERT INTO reviews(id,collection,author,title,body,rating,consent,evidence,issuer,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    public: "SELECT * FROM reviews WHERE collection=? AND status='approved' AND (?=0 OR testimonial=1) ORDER BY created_at DESC,id DESC LIMIT 13 OFFSET ?",
    inbox: `SELECT r.*, COALESCE((SELECT MAX(sequence) FROM moderation WHERE review_id=r.id), 0) AS revision
      FROM reviews r WHERE (?='' OR status=?) AND (? IS NULL OR collection=?)
        AND (? IS NULL OR (evidence IS NOT NULL)=?) AND (? IS NULL OR testimonial=?)
        AND (? IS NULL OR rating>=?) ORDER BY created_at DESC,id DESC LIMIT 26 OFFSET ?`,
    review: "SELECT * FROM reviews WHERE id=?",
    moderate: "UPDATE reviews SET status=?,testimonial=? WHERE id=? RETURNING *",
    record: "INSERT INTO moderation(review_id,prior_status,status,testimonial,changed_at) VALUES(?,?,?,?,?)",
    revision: "SELECT COALESCE(MAX(sequence),0) AS value FROM moderation WHERE review_id=?",
    history: "SELECT prior_status,status,testimonial,changed_at FROM moderation WHERE review_id=? ORDER BY sequence DESC LIMIT 50",
    stats: "SELECT (SELECT COUNT(*) FROM collections) AS collections, (SELECT COUNT(*) FROM reviews WHERE status='pending') AS pending, (SELECT COUNT(*) FROM reviews WHERE status='approved') AS public_reviews",
  }).map(([name, statement]) => [name, database.prepare(statement)]));
  const buckets = new Map();
  let proofRequests = 0;
  let stop;

  function checkRate(address) {
    const time = now();
    while (buckets.size && buckets.values().next().value.until <= time) buckets.delete(buckets.keys().next().value);
    const bucket = buckets.get(address) ?? { count: 0, until: time + 60_000 };
    if (!buckets.has(address) && buckets.size >= 2048 || ++bucket.count > 12) return false;
    buckets.set(address, bucket);
    return true;
  }

  async function prove(collection, token) {
    if (!endpoint) throw new InputError("Customer verification is unavailable.");
    if (proofRequests >= 4) throw new InputError("Customer verification is busy. Try again shortly.", 503);
    proofRequests += 1;
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
        headers: { authorization: "Bearer " + evidenceBearer, "content-type": "application/json" },
        body: JSON.stringify({ collection, token }),
      });
      if (response.status === 404) {
        void response.body?.cancel().catch(() => {});
        throw new InputError("The customer verification code could not be confirmed.", 422);
      }
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => {});
        throw new Error("Evidence provider returned an unusable response.");
      }
      const chunks = [];
      let length = 0;
      for await (const bytes of response.body) {
        length += bytes.byteLength;
        if (length > 2048) throw new Error("Evidence provider response exceeds the limit.");
        chunks.push(bytes);
      }
      const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      if (!result || result.valid !== true || result.collection !== collection ||
          typeof result.issuer !== "string" || !slug.test(result.issuer) ||
          typeof result.reference !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(result.reference)) {
        throw new InputError("The customer verification code could not be confirmed.", 422);
      }
      return { issuer: result.issuer, evidence: hash(JSON.stringify([result.issuer, result.reference])).toString("hex") };
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError("Customer verification is temporarily unavailable.", 503);
    } finally {
      proofRequests -= 1;
    }
  }

  function pagination(query, pageSize) {
    const raw = query.get("offset") ?? "0";
    const number = Number(raw);
    if (!/^\d{1,5}$/u.test(raw) || number > 12_000 || number % pageSize) {
      throw new InputError("Use a valid page offset.");
    }
    return number;
  }

  async function handle(request, response) {
    const rawPath = request.url ?? "";
    if (!rawPath.startsWith("/") || rawPath.startsWith("//") || rawPath.includes("\\") || rawPath.length > 2048) {
      throw new InputError("Invalid request path.");
    }
    const { pathname, searchParams } = new URL(rawPath, sameOrigin);
    const { method } = request;
    if (method === "GET" && pathname === "/health") {
      database.prepare("SELECT 1").get();
      return send(response, 200, { ready: true, service: "reviews_testimonials" });
    }
    if (method === "GET" && assets.has(pathname)) {
      const { data, type } = assets.get(pathname);
      return send(response, 200, data, type);
    }
    if (method === "GET" && pathname === "/admin") return send(response, 200, adminPage, "text/html; charset=utf-8");
    const visitor = /^(\/v1)?\/(reviews|testimonials)\/([a-z][a-z0-9_-]{1,47})$/.exec(pathname);
    if (visitor && method === "GET") {
      const [, version, kind, key] = visitor;
      const collection = sql.collection.get(key);
      if (!collection) {
        if (version) throw new InputError("Collection not found.", 404);
        return send(response, 404, notFound, "text/html; charset=utf-8");
      }
      if (searchParams.size > 1 || [...searchParams.keys()].some(name => name !== "offset")) {
        throw new InputError("Use the public offset at most once.");
      }
      const offset = pagination(searchParams, 12);
      const curated = kind === "testimonials";
      const rows = sql.public.all(key, curated ? 1 : 0, offset);
      const reviews = rows.slice(0, 12).map(projection);
      if (version) return send(response, 200, { collection: collectionView(collection), items: reviews, offset,
        next_offset: rows.length > 12 && offset < 12_000 ? offset + 12 : null,
        ...(rows.length > 12 && offset === 12_000 && { truncated: true }),
      });
      return send(response, 200, publicPage(collectionView(collection), reviews, curated, offset, rows.length > 12), "text/html; charset=utf-8");
    }
    if (request.headers.origin && request.headers.origin !== sameOrigin) throw new InputError("Origin is not allowed.", 403);
    if (visitor && visitor[1] && visitor[2] === "reviews" && method === "POST") {
      const collection = visitor[3];
      if (!sql.collection.get(collection)) throw new InputError("Collection not found.", 404);
      if (!checkRate(request.socket.remoteAddress ?? "unknown")) {
        return send(response, 429, { error: "Please wait before trying again." }, undefined, { "retry-after": "60" });
      }
      const input = await parse(request);
      shape(input, ["author", "title", "body", "rating", "proof", "publishConsent", "testimonialConsent", "website"]);
      if (typeof input.website !== "string" || input.website.length > 180) throw new InputError("Invalid review request.");
      if (input.website) return send(response, 202, { accepted: true });
      const author = text(input.author, 1, 80, "Display name");
      const title = text(input.title, 1, 120, "Headline");
      const body = text(input.body, 20, 2000, "Review");
      if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5 ||
          input.publishConsent !== true || typeof input.testimonialConsent !== "boolean") {
        throw new InputError("Choose a rating and confirm the publication consent.", 422);
      }
      const proof = input.proof === "" || input.proof === undefined ? null : await prove(collection, text(input.proof, 8, 180, "Verification code"));
      try {
        sql.write.run(randomUUID(), collection, author, title, body, input.rating, Number(input.testimonialConsent),
          proof?.evidence ?? null, proof?.issuer ?? null, new Date(now()).toISOString());
      } catch (error) {
        if (error.errcode === 2067) throw new InputError("That verified customer experience already has a review.", 409);
        throw error;
      }
      return send(response, 202, { accepted: true });
    }
    if (!pathname.startsWith("/v1/admin/")) throw new InputError("Route not found.", 404);
    if (!timingSafeEqual(hash(request.headers.authorization ?? ""), authorization)) {
      return send(response, 401, { error: "Administration credentials required." }, undefined, { "www-authenticate": "Bearer" });
    }
    if (method === "GET" && pathname === "/v1/admin/summary") return send(response, 200, sql.stats.get());
    if (method === "GET" && pathname === "/v1/admin/collections") return send(response, 200, { items: sql.collections.all().map(row => collectionView(row, true)) });
    if (method === "POST" && pathname === "/v1/admin/collections") {
      const input = await parse(request);
      shape(input, ["key", "label"]);
      if (typeof input.key !== "string" || !slug.test(input.key)) throw new InputError("Invalid collection key.");
      if (sql.stats.get().collections >= 100) throw new InputError("The site has reached its collection limit.", 409);
      const label = text(input.label, 1, 120, "Collection label");
      if (!sql.insertCollection.run(input.key, label).changes) throw new InputError("Collection already exists.", 409);
      return send(response, 201, { key: input.key, label });
    }
    const appearancePath = /^\/v1\/admin\/collections\/([a-z][a-z0-9_-]{1,47})\/appearance$/u.exec(pathname);
    if (method === "POST" && appearancePath) {
      const input = await parse(request);
      shape(input, ["expected_revision", "palette", "layout"]);
      if (!Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0 ||
          !["paper", "ink", "sand"].includes(input.palette) || !["grid", "stacked"].includes(input.layout)) {
        throw new InputError("Choose a supported collection palette and layout with a valid revision.");
      }
      const key = appearancePath[1];
      if (!sql.collection.get(key)) throw new InputError("Collection not found.", 404);
      const written = input.expected_revision === 0
        ? sql.startAppearance.run(key, input.palette, input.layout)
        : sql.updateAppearance.run(input.palette, input.layout, key, input.expected_revision);
      if (!written.changes) throw new InputError("Collection styles changed. Reopen the workspace before editing.", 409);
      return send(response, 200, collectionView(sql.collection.get(key), true));
    }
    if (method === "GET" && pathname === "/v1/admin/inbox") {
      const status = searchParams.get("status") ?? "";
      if (status && !states.includes(status)) throw new InputError("Invalid moderation status.");
      const params = Object.fromEntries(searchParams);
      if (searchParams.size !== Object.keys(params).length ||
          Object.keys(params).some(key => !["status", "offset", "collection", "verified", "testimonial", "minimum_rating"].includes(key))) {
        throw new InputError("Use each available inbox filter at most once.");
      }
      const selection = value => value === undefined ? null : value === "true" ? 1 : value === "false" ? 0 : NaN;
      const { collection = null } = params;
      const verified = selection(params.verified), testimonial = selection(params.testimonial);
      const rating = params.minimum_rating === undefined ? null : Number(params.minimum_rating);
      if ((collection !== null && !slug.test(collection)) || Number.isNaN(verified) || Number.isNaN(testimonial) ||
          (rating !== null && !/^[1-5]$/u.test(params.minimum_rating))) throw new InputError("Invalid inbox filters.");
      const offset = pagination(searchParams, 25);
      const page = sql.inbox.all(status, status, collection, collection, verified, verified, testimonial, testimonial, rating, rating, offset);
      const items = page.slice(0, 25).map((review) => ({
        ...projection(review), id: review.id, collection: review.collection, status: review.status,
        testimonial_consent: Boolean(review.consent), testimonial: Boolean(review.testimonial), issuer: review.issuer, revision: review.revision,
      }));
      const next = page.length === 26 ? offset + 25 : null;
      return send(response, 200, { items, offset, next_offset: next !== null && next <= 12_000 ? next : null,
        ...(next !== null && next > 12_000 && { truncated: true }) });
    }
    const history = /^\/v1\/admin\/inbox\/([0-9a-f-]{36})\/history$/.exec(pathname);
    if (history && method === "GET") {
      if (!sql.review.get(history[1])) throw new InputError("Review not found.", 404);
      return send(response, 200, { items: sql.history.all(history[1]) });
    }
    const moderation = /^\/v1\/admin\/inbox\/([0-9a-f-]{36})$/.exec(pathname);
    if (moderation && method === "POST") {
      const input = await parse(request);
      shape(input, ["status", "testimonial", "expected_revision"]);
      if (!states.includes(input.status) || typeof input.testimonial !== "boolean" ||
          (input.expected_revision !== undefined && (!Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0))) {
        throw new InputError("Invalid moderation request.");
      }
      let edited;
      database.exec("BEGIN IMMEDIATE");
      try {
        const review = sql.review.get(moderation[1]);
        if (!review) throw new InputError("Review not found.", 404);
        if (input.expected_revision !== undefined && input.expected_revision !== sql.revision.get(review.id).value) {
          throw new InputError("The review changed. Reload the moderation inbox.", 409);
        }
        if (input.testimonial && (!review.consent || input.status !== "approved")) {
          throw new InputError("Only approved reviews with author consent can be featured as testimonials.", 422);
        }
        edited = sql.moderate.get(input.status, Number(input.testimonial), review.id);
        if (review.status !== edited.status || review.testimonial !== edited.testimonial) {
          sql.record.run(review.id, review.status, edited.status, edited.testimonial, new Date(now()).toISOString());
        }
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
      return send(response, 200, { status: edited.status, testimonial: Boolean(edited.testimonial) });
    }
    throw new InputError("Route not found.", 404);
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
    void handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      send(response, error.status ?? 500, { error: error instanceof InputError ? error.message : "Review request failed." },
        undefined, error.status === 413 ? { connection: "close" } : {});
    });
  });
  server.maxConnections = 128;
  return { server, close: () => stop ??= new Promise((done) => server.close(done)).then(() => database.close()) };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createReviewsServer({
    publicOrigin: process.env.REVIEWS_ORIGIN ?? "http://127.0.0.1:4334",
    databasePath: process.env.REVIEWS_DB_PATH ?? ".data/reviews.sqlite",
    adminBearer: process.env.REVIEWS_ADMIN_BEARER, evidenceUrl: process.env.REVIEWS_EVIDENCE_URL,
    evidenceBearer: process.env.REVIEWS_EVIDENCE_BEARER,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.REVIEWS_PORT ?? 4334), process.env.REVIEWS_HOST ?? "127.0.0.1", () => {
    console.log("Reviews & Testimonials is listening on port " + app.server.address().port);
  });
}
