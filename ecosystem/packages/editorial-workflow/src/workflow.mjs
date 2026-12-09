import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
    CREATE INDEX IF NOT EXISTS recipient_events ON events(recipient_id, id DESC);
  `);
  const get = db.prepare("SELECT * FROM workflows WHERE entry_id=?");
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
  function advance(row, actor, changes, action, recipient) {
    return tx(() => {
      const updated = { ...row, ...changes, updated_at: stamp() };
      const result = save.run(updated.stage, updated.cms_version, updated.run_at, updated.operation, updated.next_stage,
        updated.note, updated.updated_at, row.entry_id, row.version);
      rule(result.changes === 1, 409, "Editorial assignment changed.");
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
      if (String(entry.updated_at) === row.cms_version && entry.status === "draft") {
        const changes = target === "scheduled" ? { status: target, published_at: row.run_at } : { status: target };
        const result = await cms(token, "/v1/entries/" + row.entry_id + "/compose", {
          method: "PATCH", body: { entry: changes, expected_updated_at: row.cms_version, revision_note: note },
        });
        entry = result.entry;
      } else {
        const revisions = await cms(token, "/v1/entries/" + row.entry_id + "/revisions?limit=50");
        rule(revisions.items.some((revision) => revision.revision_note === note), 409, "CMS content changed before the requested operation.");
      }
      const alreadyPublished = target === "scheduled" && entry.status === "published";
      rule(entry.status === target || alreadyPublished, 409, "CMS entry state differs from the approved operation.");
      if (target === "scheduled" && !alreadyPublished) {
        rule(String(entry.published_at) === row.run_at, 409, "CMS schedule differs from the approved operation.");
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
        const insert = db.prepare(`INSERT INTO workflows VALUES(?,?,?,'writing',1,NULL,NULL,NULL,NULL,'',?)`);
        insert.run(entry_id, assignee_id, reviewer_id, stamp());
        event.run(entry_id, actor.id, assignee_id, "assigned", stamp());
        return get.get(entry_id);
      });
    },
    get(actor, entryId) {
      const row = rowFor(entryId);
      rule(permitted(row, actor), 404, "Editorial assignment was not found.");
      return row;
    },
    list(actor) {
      if (permits(actor, "admin.users")) return db.prepare("SELECT * FROM workflows ORDER BY updated_at DESC, entry_id LIMIT 100").all();
      return db.prepare("SELECT * FROM workflows WHERE assignee_id=? OR reviewer_id=? ORDER BY updated_at DESC, entry_id LIMIT 100").all(actor.id, actor.id);
    },
    inbox(actor) {
      return db.prepare("SELECT * FROM events WHERE recipient_id=? ORDER BY id DESC LIMIT 100").all(actor.id);
    },
    calendar(actor, from, until) {
      return db.prepare(`SELECT * FROM workflows WHERE run_at>=? AND run_at<? AND stage IN ('queued','published')
        AND (? OR assignee_id=? OR reviewer_id=?) ORDER BY run_at, entry_id LIMIT 100`)
        .all(from, until, Number(permits(actor, "admin.users")), actor.id, actor.id);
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
        return advance(row, actor, { stage: "review_requested", cms_version: String(entry.updated_at), note },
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
        if (entry.status === "scheduled") return row;
        rule(entry.status === "published", 409, "CMS entry is no longer scheduled or published.");
        return advance(row, actor, { stage: "published", cms_version: String(entry.updated_at) }, action, row.assignee_id);
      }
      if (action === "approve" || action === "request_changes") {
        rule(row.stage === "review_requested", 409, "A pending review is required.");
        const entry = await cms(token, "/v1/entries/" + entryId);
        const accept = action === "approve";
        if (accept) rule(entry.status === "draft" && String(entry.updated_at) === row.cms_version, 409, "The draft changed after review was requested.");
        return advance(row, actor, { stage: accept ? "approved" : "changes_requested", note }, action, row.assignee_id);
      }
      rule(action === "schedule" || action === "publish", 400, "Unknown editorial operation.");
      rule(row.stage === "approved", 409, "An approved draft is required.");
      const date = typeof at === "string" ? new Date(at) : null;
      if (action === "schedule") rule(date && Number.isFinite(date.getTime()) && date.getTime() > now() &&
        date.getTime() < now() + 365 * 86_400_000, 400, "Choose a scheduled instant within the next year.");
      const entry = await cms(token, "/v1/entries/" + entryId);
      rule(entry.status === "draft" && String(entry.updated_at) === row.cms_version, 409, "The approved draft changed.");
      const applying = advance(row, actor, { stage: "applying", next_stage: action === "schedule" ? "queued" : "published",
        operation: randomUUID(), run_at: action === "schedule" ? date.toISOString() : stamp(), note },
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
