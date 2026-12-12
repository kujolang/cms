import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseIsoInstant } from "./iso-instant.mjs";

export class WorkflowError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const rule = (condition, status, message) => {
  if (!condition) throw new WorkflowError(status, message);
};
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const stages = new Set(["writing", "review_requested", "approved", "changes_requested", "applying", "queued", "published"]);
const composeFields = ["id", "content_type_key", "slug", "title", "excerpt", "body", "status", "meta_json", "author_id",
  "published_at", "unpublish_at"];
const digest = value => createHash("sha256").update(value).digest("hex");

export function composeEntryHash(entry) {
  const terms = (entry.terms ?? []).map(term => term.id).sort((a, b) => a - b);
  const fields = composeFields.map(field => digest(entry[field] == null ? "n" : "v" + String(entry[field])));
  return digest(fields.join("") + ":" + terms.join(","));
}

function scheduledContent(entry) {
  return composeEntryHash({ ...entry, status: null, published_at: null });
}

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  }
  return value;
}

function reviewedDraft(entry) {
  const raw = entry.meta_json ?? "{}";
  let metadata;
  try { metadata = ordered(JSON.parse(raw)); }
  catch { throw new WorkflowError(409, "CMS draft metadata is not valid JSON."); }
  return digest(composeEntryHash(entry) + ":" + JSON.stringify(metadata));
}

export function permits(user, needed) {
  return Array.isArray(user?.permissions) && user.permissions.some((permission) =>
    permission === "*" || permission === needed || (typeof permission === "string" && permission.endsWith(".*") &&
      needed.startsWith(permission.slice(0, -1))));
}

function reviewer(user) {
  return permits(user, "cms.write") || (permits(user, "entries.edit") && permits(user, "entries.publish"));
}

function writer(user) {
  return reviewer(user) || permits(user, "entries.edit_own") || permits(user, "entries.create");
}

export function openWorkflow({ databasePath, now = Date.now, cms }) {
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS workflows (
      entry_id INTEGER PRIMARY KEY, assignee_id INTEGER NOT NULL, reviewer_id INTEGER NOT NULL,
      stage TEXT NOT NULL, version INTEGER NOT NULL, cms_version TEXT, run_at TEXT, operation TEXT,
      next_stage TEXT, note TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL,
      action TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS review_fingerprints (
      entry_id INTEGER PRIMARY KEY REFERENCES workflows(entry_id), fingerprint TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS scheduled_content_fingerprints (
      entry_id INTEGER PRIMARY KEY REFERENCES workflows(entry_id), fingerprint TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recipient_events ON events(recipient_id, id DESC);
  `);
  const get = db.prepare("SELECT * FROM workflows WHERE entry_id=?");
  const loadReview = db.prepare("SELECT fingerprint FROM review_fingerprints WHERE entry_id=?");
  const saveReview = db.prepare(`INSERT INTO review_fingerprints(entry_id,fingerprint) VALUES(?,?)
    ON CONFLICT(entry_id) DO UPDATE SET fingerprint=excluded.fingerprint`);
  const loadScheduled = db.prepare("SELECT fingerprint FROM scheduled_content_fingerprints WHERE entry_id=?");
  const saveScheduled = db.prepare(`INSERT INTO scheduled_content_fingerprints(entry_id,fingerprint) VALUES(?,?)
    ON CONFLICT(entry_id) DO UPDATE SET fingerprint=excluded.fingerprint`);
  const event = db.prepare("INSERT INTO events(entry_id, actor_id, recipient_id, action, created_at) VALUES(?,?,?,?,?)");
  const save = db.prepare(`
    UPDATE workflows SET stage=?, version=version+1, cms_version=?, run_at=?, operation=?,
      next_stage=?, note=?, updated_at=? WHERE entry_id=? AND version=?
  `);
  const active = new Set();
  const stamp = () => new Date(now()).toISOString();

  function tx(operation) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function rowFor(entryId) {
    const row = get.get(entryId);
    rule(row, 404, "Editorial assignment was not found.");
    return row;
  }
  function permitted(row, actor) {
    return permits(actor, "admin.users") || actor.id === row.assignee_id || actor.id === row.reviewer_id;
  }
  function visible(row, actor) {
    rule(permitted(row, actor), 404, "Editorial assignment was not found.");
    return row;
  }
  function currentReview(row, entry) {
    const stored = loadReview.get(row.entry_id)?.fingerprint;
    return Boolean(stored && entry.status === "draft" && String(entry.updated_at) === row.cms_version && stored === reviewedDraft(entry));
  }
  function checkedSchedule(row, entry) {
    const fingerprint = loadScheduled.get(row.entry_id)?.fingerprint;
    const contentVerified = Boolean(fingerprint && fingerprint === scheduledContent(entry));
    return { contentVerified, matches: String(entry.published_at) === row.run_at && (!fingerprint || contentVerified) };
  }
  function advance(row, actor, changes, action, recipient) {
    return tx(() => {
      const updated = { ...row, ...changes, updated_at: stamp() };
      const result = save.run(updated.stage, updated.cms_version, updated.run_at, updated.operation, updated.next_stage,
        updated.note, updated.updated_at, row.entry_id, row.version);
      rule(result.changes === 1, 409, "Editorial assignment changed.");
      if (changes.reviewFingerprint) saveReview.run(row.entry_id, changes.reviewFingerprint);
      if (changes.scheduledFingerprint) saveScheduled.run(row.entry_id, changes.scheduledFingerprint);
      event.run(row.entry_id, actor.id, recipient, action, updated.updated_at);
      return get.get(row.entry_id);
    });
  }

  async function execute(row, actor, token) {
    rule(!active.has(row.entry_id), 409, "A CMS write is already in progress.");
    active.add(row.entry_id);
    try {
      const target = row.next_stage === "queued" ? "scheduled" : "published";
      const note = "editorial-workflow:" + row.operation;
      let entry = await cms(token, "/v1/entries/" + row.entry_id);
      if (entry.status === "draft") {
        rule(currentReview(row, entry), 409, "The approved draft changed or needs a fresh review.");
        const contracts = await cms(null, "/v1/extensions/contracts");
        rule(contracts.content_workflow?.compose_entry_guard === "sha256/v1", 503,
          "The CMS guarded compose contract is required for publication.");
        const changes = target === "scheduled" ? { status: target, published_at: row.run_at } : { status: target };
        const result = await cms(token, "/v1/entries/" + row.entry_id + "/compose", {
          method: "PATCH", body: { entry: changes, expected_updated_at: row.cms_version, revision_note: note,
            expected_entry_sha256: composeEntryHash(entry) },
        });
        entry = result.entry;
      } else {
        const revisions = await cms(token, "/v1/entries/" + row.entry_id + "/revisions?limit=50");
        rule(revisions.items.some((revision) => revision.revision_note === note), 409, "CMS content changed before the requested operation.");
      }
      const alreadyPublished = target === "scheduled" && entry.status === "published";
      rule(entry.status === target || alreadyPublished, 409, "CMS entry state differs from the approved operation.");
      if (target === "scheduled") {
        rule(checkedSchedule(row, entry).matches, 409, "CMS schedule or content differs from the approved operation.");
      }
      return advance(row, actor, { stage: alreadyPublished ? "published" : row.next_stage,
        cms_version: String(entry.updated_at), operation: null, next_stage: null },
      alreadyPublished ? "published" : row.next_stage, row.assignee_id);
    } finally { active.delete(row.entry_id); }
  }

  return {
    async assign(actor, token, { entry_id, assignee_id, reviewer_id }) {
      rule(permits(actor, "admin.users"), 403, "An administrator with user-management access must assign editors.");
      rule([entry_id, assignee_id, reviewer_id].every(positive) && assignee_id !== reviewer_id, 400,
        "Positive entry, assignee, and separate reviewer IDs are required.");
      const [entry, author, editor] = await Promise.all([
        cms(token, "/v1/entries/" + entry_id), cms(token, "/v1/users/" + assignee_id), cms(token, "/v1/users/" + reviewer_id),
      ]);
      rule(entry.status === "draft", 409, "Assign an unpublished CMS draft.");
      rule(author.status === "active" && editor.status === "active", 400,
        "The assignment needs an active author and a separate active reviewer.");
      return tx(() => {
        rule(!get.get(entry_id), 409, "An editorial assignment already exists.");
        const assignedAt = stamp();
        const insert = db.prepare(`INSERT INTO workflows VALUES(?,?,?,'writing',1,NULL,NULL,NULL,NULL,'',?)`);
        insert.run(entry_id, assignee_id, reviewer_id, assignedAt);
        event.run(entry_id, actor.id, assignee_id, "assigned", assignedAt);
        event.run(entry_id, actor.id, reviewer_id, "review_assigned", assignedAt);
        return get.get(entry_id);
      });
    },
    get(actor, entryId) {
      return visible(rowFor(entryId), actor);
    },
    async getVerified(actor, token, entryId) {
      const row = visible(rowFor(entryId), actor);
      if (row.stage === "queued") {
        const entry = await cms(token, "/v1/entries/" + entryId);
        const checked = checkedSchedule(row, entry);
        const publicationState = checked.matches && ["scheduled", "published"].includes(entry.status) ? entry.status : "requires_review";
        return { ...row, review_verified: false, content_verified: checked.contentVerified, publication_state: publicationState };
      }
      const reviewVerified = ["review_requested", "approved"].includes(row.stage) &&
        currentReview(row, await cms(token, "/v1/entries/" + entryId));
      return { ...row, review_verified: reviewVerified };
    },
    list(actor, { stage = null, role = null } = {}) {
      rule(stage === null || stages.has(stage), 400, "Unknown editorial stage filter.");
      rule(role === null || ["writer", "reviewer"].includes(role), 400, "Unknown assignment role filter.");
      return db.prepare(`SELECT * FROM workflows
        WHERE (? IS NULL OR stage=?) AND (? OR assignee_id=? OR reviewer_id=?)
          AND (? IS NULL OR (?='writer' AND assignee_id=?) OR (?='reviewer' AND reviewer_id=?))
        ORDER BY updated_at DESC, entry_id LIMIT 100`)
        .all(stage, stage, Number(permits(actor, "admin.users")), actor.id, actor.id, role, role, actor.id, role, actor.id);
    },
    inbox(actor, before = Number.MAX_SAFE_INTEGER, limit = 100) {
      rule(positive(before) && positive(limit) && limit <= 100, 400, "Invalid inbox page.");
      return db.prepare("SELECT * FROM events WHERE recipient_id=? AND id<? ORDER BY id DESC LIMIT ?").all(actor.id, before, limit);
    },
    calendar(actor, from, until, stage = null) {
      rule(stage === null || ["queued", "published"].includes(stage), 400, "Choose queued or published calendar items.");
      return db.prepare(`SELECT * FROM workflows WHERE run_at>=? AND run_at<? AND stage IN ('queued','published')
        AND (? IS NULL OR stage=?) AND (? OR assignee_id=? OR reviewer_id=?) ORDER BY run_at, entry_id LIMIT 100`)
        .all(from, until, stage, stage, Number(permits(actor, "admin.users")), actor.id, actor.id);
    },
    async action(actor, token, entryId, { action, expected_version, note = "", at }) {
      const row = rowFor(entryId);
      rule(permitted(row, actor), 404, "Editorial assignment was not found.");
      rule(row.version === expected_version, 409, "Editorial assignment changed.");
      rule(typeof note === "string" && note.length <= 1000, 400, "The workflow note exceeds 1,000 characters.");
      if (action === "request_review") {
        rule(actor.id === row.assignee_id && writer(actor), 403, "Only the assigned writer can request review.");
        rule(["writing", "changes_requested"].includes(row.stage), 409, "The assignment is not accepting a review request.");
        const entry = await cms(token, "/v1/entries/" + entryId);
        rule(entry.status === "draft" && entry.updated_at, 409, "Review requires a current CMS draft.");
        return advance(row, actor, { stage: "review_requested", cms_version: String(entry.updated_at), note,
          reviewFingerprint: reviewedDraft(entry) },
          action, row.reviewer_id);
      }
      rule(actor.id === row.reviewer_id && reviewer(actor), 403, "Only the assigned reviewer can perform this operation.");
      if (action === "retry") {
        rule(row.stage === "applying", 409, "No CMS write is awaiting recovery.");
        return execute(row, actor, token);
      }
      if (action === "reset") {
        rule(row.stage === "applying" && !active.has(row.entry_id), 409, "No idle CMS write is awaiting recovery.");
        active.add(entryId);
        try {
          const entry = await cms(token, "/v1/entries/" + entryId);
          rule(entry.status === "draft" && String(entry.updated_at) === row.cms_version, 409, "A changed CMS entry needs manual reconciliation.");
          return advance(row, actor, { stage: "approved", operation: null, run_at: null, next_stage: null, note },
            action, row.assignee_id);
        } finally { active.delete(entryId); }
      }
      if (action === "sync") {
        rule(row.stage === "queued", 409, "Only queued assignments can be synchronized.");
        const entry = await cms(token, "/v1/entries/" + entryId);
        rule(["scheduled", "published"].includes(entry.status), 409, "CMS entry is no longer scheduled or published.");
        rule(checkedSchedule(row, entry).matches, 409, "CMS schedule or content differs from the approved operation.");
        if (entry.status === "scheduled") return row;
        return advance(row, actor, { stage: "published", cms_version: String(entry.updated_at) }, action, row.assignee_id);
      }
      if (action === "approve" || action === "request_changes") {
        const accept = action === "approve";
        const reopen = !accept && row.stage === "approved";
        const unscheduled = !accept && row.stage === "queued";
        rule(row.stage === "review_requested" || reopen || unscheduled, 409, "A pending review, stale approval, or returned draft is required.");
        const entry = await cms(token, "/v1/entries/" + entryId);
        if (accept) rule(currentReview(row, entry), 409, "The draft changed or needs a fresh review.");
        if (reopen) rule(entry.status === "draft" && entry.updated_at && !currentReview(row, entry),
          409, "Only a changed approved draft can be returned for review.");
        if (unscheduled) rule(entry.status === "draft" && entry.updated_at, 409, "Return the scheduled entry to draft before requesting changes.");
        return advance(row, actor, { stage: accept ? "approved" : "changes_requested", note,
          ...(unscheduled && { cms_version: null, run_at: null }) }, action, row.assignee_id);
      }
      rule(action === "schedule" || action === "publish", 400, "Unknown editorial operation.");
      rule(row.stage === "approved", 409, "An approved draft is required.");
      const scheduled = action === "schedule" ? parseIsoInstant(at) : NaN;
      if (action === "schedule") rule(Number.isFinite(scheduled) && scheduled > now() &&
        scheduled < now() + 365 * 86_400_000, 400, "Choose a scheduled instant within the next year.");
      const entry = await cms(token, "/v1/entries/" + entryId);
      rule(currentReview(row, entry), 409, "The approved draft changed or needs a fresh review.");
      const applying = advance(row, actor, { stage: "applying", next_stage: action === "schedule" ? "queued" : "published",
        operation: randomUUID(), run_at: action === "schedule" ? new Date(scheduled).toISOString() : stamp(), note,
        ...(action === "schedule" && { scheduledFingerprint: scheduledContent(entry) }) },
      "apply_" + action, row.assignee_id);
      return execute(applying, actor, token);
    },
    stats() {
      return { assignments: db.prepare("SELECT count(*) AS total FROM workflows").get().total,
        queued: db.prepare("SELECT count(*) AS total FROM workflows WHERE stage='queued'").get().total };
    },
    close() { db.close(); },
  };
}
