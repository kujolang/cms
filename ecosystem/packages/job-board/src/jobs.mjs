import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class JobError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function check(condition, status, message) { if (!condition) throw new JobError(status, message); }
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const slug = /^[a-z0-9][a-z0-9-]{0,159}$/u;
export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export const categories = new Set(["full-time", "part-time", "contract", "internship", "temporary"]);
export const workplaces = new Set(["remote", "hybrid", "on-site"]);
const clean = (value, max) => typeof value === "string" && value.trim().length > 0 && value.trim().length <= max &&
  !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : null;
const permission = (actor, name) => actor.permissions?.some((item) => item === "*" || item === name ||
  (typeof item === "string" && item.endsWith(".*") && name.startsWith(item.slice(0, -1))));
export const administrator = (actor) => Boolean(permission(actor, "admin.settings"));
export const reviewer = (actor) => administrator(actor) || Boolean(permission(actor, "jobs.review") || permission(actor, "cms.write"));

function meta(row) {
  if (typeof row?.meta_json !== "string" || row.meta_json.length > 128 * 1024) return null;
  try { return JSON.parse(row.meta_json); } catch { return null; }
}
function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return null;
  const parsed = Date.parse(value);
  const canonical = value.includes(".") ? value : value.slice(0, -1) + ".000Z";
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== canonical) return null;
  return parsed;
}

export function publicEmployer(row) {
  const item = meta(row)?.employer;
  const name = clean(row?.title, 200);
  if (row?.content_type_key !== "employer_profile" || row.status !== "published" || !positive(row.id) ||
      typeof row.slug !== "string" || !slug.test(row.slug) || !name || item?.schema !== "kujo.cms.employer/v1") return null;
  const industry = clean(item.industry, 120);
  const location = clean(item.location, 120);
  if (!industry || !location) return null;
  let website = null;
  if (typeof item.website === "string" && item.website.length <= 512) {
    try {
      const url = new URL(item.website);
      if (url.protocol === "https:" && !url.username && !url.password) website = url.href;
    } catch {}
  }
  return { slug: row.slug, name, industry, location, website, summary: clean(row.excerpt, 400) ?? "" };
}

export function publicJob(row, now) {
  const item = meta(row)?.job_board;
  const title = clean(row?.title, 200);
  if (row?.content_type_key !== "job_listing" || row.status !== "published" || !positive(row.id) ||
      typeof row.slug !== "string" || !slug.test(row.slug) || !title || item?.schema !== "kujo.cms.job-board/v1") return null;
  const location = clean(item.location, 120);
  const close = date(item.closes_at);
  if (!location || close === null || close <= now || !categories.has(item.employment) || !workplaces.has(item.workplace) ||
      typeof item.employer_slug !== "string" || !slug.test(item.employer_slug)) return null;
  return { id: row.id, slug: row.slug, title, employer_slug: item.employer_slug, workplace: item.workplace,
    employment: item.employment, location, closes_at: item.closes_at, summary: clean(row.excerpt, 400) ?? "" };
}

export function submission(input, notice) {
  check(input.consent === true && input.notice_version === notice, 422, "Accept the current application privacy notice.");
  const name = clean(input.name, 120);
  const email = clean(input.email, 254)?.toLowerCase();
  const message = typeof input.message === "string" ? input.message.trim() : "";
  check(name && email && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email) && typeof input.message === "string" &&
    message.length >= 5 && message.length <= 3000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message),
  422, "Provide a name, email and short application.");
  check(typeof input.request_id === "string" && uuid.test(input.request_id), 400, "Supply a version-four request UUID.");
  return { name, email, message, request_id: input.request_id, notice };
}

const transitions = { received: ["reviewing", "rejected", "withdrawn"], reviewing: ["shortlisted", "rejected", "withdrawn"],
  shortlisted: ["hired", "rejected", "withdrawn"], hired: [], rejected: [], withdrawn: [] };

function privateFile(path) {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error("Job Board requires a private mode-0600 database file.");
}

export function openApplications({ path, days, now = Date.now }) {
  privateFile(path);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS job_scopes (job_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      PRIMARY KEY(job_id,user_id)) STRICT;
    CREATE TABLE IF NOT EXISTS applicants (id TEXT PRIMARY KEY, job_id INTEGER NOT NULL, request_id TEXT NOT NULL,
      request_hash TEXT NOT NULL, applicant TEXT NOT NULL, email TEXT NOT NULL, message TEXT NOT NULL,
      notice TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, reviewed_by INTEGER, UNIQUE(job_id,request_id)) STRICT;
    CREATE INDEX IF NOT EXISTS applicants_job_expiry ON applicants(job_id,expires_at);
  `);
  const row = db.prepare("SELECT * FROM applicants WHERE job_id=? AND id=? AND expires_at>?");
  const deadline = db.prepare("SELECT count(*) AS records FROM applicants WHERE job_id=? AND expires_at<=?");
  function transaction(action) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = action(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function scope(actor, jobId) {
    check(reviewer(actor), 403, "Applicant review permission is required.");
    if (!administrator(actor)) check(db.prepare("SELECT 1 FROM job_scopes WHERE job_id=? AND user_id=?").get(jobId, actor.id),
      404, "Applicant board was not found.");
  }
  function summary(item) {
    return { id: item.id, job_id: item.job_id, name: item.applicant, email: item.email, status: item.status,
      version: item.version, created_at: item.created_at, expires_at: item.expires_at };
  }
  return {
    apply(jobId, input) {
      return transaction(() => {
        const time = now();
        const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
        const existing = db.prepare("SELECT id,request_hash,expires_at FROM applicants WHERE job_id=? AND request_id=?").get(jobId, input.request_id);
        if (existing && existing.expires_at > time) {
          check(existing.request_hash === hash, 409, "Request UUID was already used.");
          return { receipt: existing.id };
        }
        if (existing) db.prepare("DELETE FROM applicants WHERE id=?").run(existing.id);
        check(db.prepare("SELECT count(*) AS n FROM applicants WHERE job_id=? AND expires_at>?").get(jobId, time).n < 3000,
          503, "Applications for this listing are temporarily unavailable.");
        const receipt = randomUUID();
        db.prepare("INSERT INTO applicants VALUES(?,?,?,?,?,?,?,?,'received',1,?,?,?,NULL)").run(receipt, jobId, input.request_id,
          hash, input.name, input.email, input.message, input.notice, time, time, time + days * 86_400_000);
        return { receipt };
      });
    },
    grant(actor, jobId, userId, enabled) {
      check(administrator(actor), 403, "CMS administration permission is required.");
      if (enabled) db.prepare("INSERT OR IGNORE INTO job_scopes VALUES(?,?)").run(jobId, userId);
      else db.prepare("DELETE FROM job_scopes WHERE job_id=? AND user_id=?").run(jobId, userId);
      return { job_id: jobId, user_id: userId, enabled };
    },
    list(actor, jobId, offset, status = null, limit = 50) {
      scope(actor, jobId);
      check(status === null || Object.hasOwn(transitions, status), 400, "Invalid application status filter.");
      check(Number.isInteger(limit) && limit >= 1 && limit <= 50, 400, "Use an applicant page size from 1 to 50.");
      const time = now();
      const rows = db.prepare(`SELECT * FROM applicants WHERE job_id=? AND expires_at>? AND (? IS NULL OR status=?)
        ORDER BY created_at DESC,id LIMIT ? OFFSET ?`).all(jobId, time, status, status, limit + 1, offset);
      return { items: rows.slice(0, limit).map(summary), offset, next_offset: rows.length > limit ? offset + limit : null };
    },
    overview(actor, jobId) {
      scope(actor, jobId);
      const counts = Object.fromEntries(Object.keys(transitions).map(status => [status, 0]));
      const rows = db.prepare("SELECT status,count(*) AS count FROM applicants WHERE job_id=? AND expires_at>? GROUP BY status")
        .all(jobId, now());
      for (const { status, count } of rows) counts[status] = count;
      return { job_id: jobId, counts, total: rows.reduce((total, row) => total + row.count, 0) };
    },
    detail(actor, jobId, id) {
      scope(actor, jobId);
      const item = row.get(jobId, id, now());
      check(item, 404, "Application was not found.");
      return { ...summary(item), message: item.message, notice_version: item.notice, reviewed_by: item.reviewed_by, updated_at: item.updated_at,
        available_transitions: [...(transitions[item.status] ?? [])] };
    },
    update(actor, jobId, id, input) {
      return transaction(() => {
        const item = this.detail(actor, jobId, id);
        check(item.version === input.expected_version, 409, "Application status changed.");
        check(transitions[item.status]?.includes(input.status), 422, "Application status transition is unavailable.");
        db.prepare("UPDATE applicants SET status=?,version=version+1,reviewed_by=?,updated_at=? WHERE job_id=? AND id=?")
          .run(input.status, actor.id, now(), jobId, id);
        return this.detail(actor, jobId, id);
      });
    },
    retain(actor, jobId, apply) {
      check(administrator(actor), 403, "CMS administration permission is required.");
      return transaction(() => {
        const time = now();
        const records = deadline.get(jobId, time).records;
        if (apply) db.prepare("DELETE FROM applicants WHERE job_id=? AND expires_at<=?").run(jobId, time);
        return { job_id: jobId, expired: records, removed: apply ? records : 0 };
      });
    },
    close() { db.close(); },
  };
}
