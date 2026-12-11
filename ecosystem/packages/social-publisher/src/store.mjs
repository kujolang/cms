import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SocialError, validateSchedule } from "./contracts.mjs";

export function socialStore(databasePath, now) {
  const file = resolve(databasePath);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(file, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077) throw new Error("Use a private SQLite file.");
  const db = new DatabaseSync(file);
  if (db.prepare("PRAGMA user_version").get().user_version > 1) {
    db.close();
    throw new Error("Social Publisher data requires a newer runtime.");
  }
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY, author INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'draft',
      text TEXT NOT NULL, warning TEXT NOT NULL, visibility TEXT NOT NULL, deliver_at INTEGER NOT NULL, destination TEXT NOT NULL,
      approver INTEGER, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, lease TEXT, lease_until INTEGER, last_attempt_at INTEGER,
      provider_id TEXT UNIQUE, provider_url TEXT, provider_at INTEGER, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id), state TEXT NOT NULL,
      revision INTEGER NOT NULL, actor INTEGER, reason TEXT, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS social_due ON posts(state,next_at);
    CREATE INDEX IF NOT EXISTS social_history ON history(post_id,id);
    PRAGMA user_version=1;
  `);
  const query = Object.fromEntries(Object.entries({
    get: "SELECT * FROM posts WHERE id=?",
    create: "INSERT INTO posts(id,author,text,warning,visibility,deliver_at,destination,created_at) VALUES(?,?,?,?,?,?,?,?)",
    edit: "UPDATE posts SET text=?,warning=?,visibility=?,deliver_at=?,destination=?,revision=revision+1 WHERE id=?",
    approve: "UPDATE posts SET state='approved',approver=?,next_at=deliver_at WHERE id=?",
    cancel: "UPDATE posts SET state='canceled' WHERE id=?",
    claim: "UPDATE posts SET state='delivering',lease=?,lease_until=?,last_attempt_at=?,attempts=attempts+1 WHERE id=?",
    due: "SELECT * FROM posts WHERE state IN ('approved','retry') AND next_at<=? ORDER BY next_at,id LIMIT 1",
    expired: "SELECT * FROM posts WHERE state='delivering' AND lease_until<=? ORDER BY lease_until LIMIT 1",
    defer: "UPDATE posts SET state=?,attempts=attempts-1,last_attempt_at=?,lease=NULL,lease_until=NULL WHERE id=? AND lease=?",
    settle: "UPDATE posts SET state=?,next_at=?,lease=NULL,lease_until=NULL,provider_id=?,provider_url=?,provider_at=? WHERE id=? AND lease=?",
    reconcile: "UPDATE posts SET state='delivered',provider_id=?,provider_url=?,provider_at=? WHERE id=? AND state='needs_review'",
    knownReceipt: "SELECT id FROM posts WHERE provider_id=?",
    note: "INSERT INTO history(post_id,state,revision,actor,reason,at) VALUES(?,?,?,?,?,?)",
    history: "SELECT state,revision,actor,reason,at FROM history WHERE post_id=? ORDER BY id DESC LIMIT 100",
    list: `SELECT id,revision,state,author,approver,deliver_at,provider_id FROM posts
      WHERE (author=? OR ?) AND (? IS NULL OR state=?) AND (? IS NULL OR visibility=?)
        AND (? IS NULL OR deliver_at>=?) AND (? IS NULL OR deliver_at<?)
      ORDER BY CASE WHEN ? THEN deliver_at END, created_at DESC,id LIMIT 26 OFFSET ?`,
    summary: `SELECT COALESCE(SUM(state='draft'),0) AS drafts,
      COALESCE(SUM(state IN ('approved','retry','delivering')),0) AS scheduled,
      COALESCE(SUM(state='delivered'),0) AS delivered,
      COALESCE(SUM(state='needs_review'),0) AS needs_review FROM posts`,
  }).map(([key, value]) => [key, db.prepare(value)]));
  const get = (id) => query.get.get(id);
  function transaction(run) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function note(row, actor = null, reason = null) {
    query.note.run(row.id, row.state, row.revision, actor, reason, now());
    return row;
  }
  function expect(row, version, states) {
    if (!row || row.revision !== version || !states.includes(row.state)) throw new SocialError(409, "The post has changed or already moved to another state.");
  }
  function unclaimed(row, receipt) {
    const previous = receipt && query.knownReceipt.get(receipt.id);
    if (previous && previous.id !== row.id) {
      throw new SocialError(409, "The provider receipt is already linked to a different post.");
    }
  }

  return {
    get,
    history: (id) => query.history.all(id),
    list: (actor, offset, { state, visibility, from, before, scheduled }) =>
      query.list.all(actor.id, Number(actor.approve), state, state, visibility, visibility, from, from, before, before, Number(scheduled), offset),
    summary: () => query.summary.get(),
    hasWork: () => Boolean(query.due.get(now()) || query.expired.get(now())),
    close: () => db.close(),
    create(id, fields, actor, destination) {
      return transaction(() => {
        const prior = get(id);
        if (prior) {
          if (prior.author !== actor.id || prior.destination !== destination ||
              ["text", "warning", "visibility", "deliver_at"].some((key) => prior[key] !== fields[key])) {
            throw new SocialError(409, "Draft request ID already used.");
          }
          return { row: prior, reused: true };
        }
        validateSchedule(fields.deliver_at, now());
        query.create.run(id, actor.id, fields.text, fields.warning, fields.visibility, fields.deliver_at, destination, now());
        return { row: note(get(id), actor.id), reused: false };
      });
    },
    edit(id, version, fields, actor, destination) {
      return transaction(() => {
        const row = get(id);
        expect(row, version, ["draft"]);
        query.edit.run(fields.text, fields.warning, fields.visibility, fields.deliver_at, destination, id);
        return note(get(id), actor.id);
      });
    },
    approve(id, version, actor, destination) {
      return transaction(() => {
        const row = get(id);
        expect(row, version, ["draft"]);
        if (row.author === actor.id) throw new SocialError(403, "Another CMS operator must approve the draft.");
        if (row.destination !== destination || row.deliver_at < now() - 60_000) {
          throw new SocialError(409, "Update the draft for the current destination and schedule before approval.");
        }
        query.approve.run(actor.id, id);
        return note(get(id), actor.id);
      });
    },
    cancel(id, version, actor) {
      return transaction(() => {
        expect(get(id), version, ["draft", "approved", "retry"]);
        query.cancel.run(id);
        return note(get(id), actor.id);
      });
    },
    claim() {
      return transaction(() => {
        const expired = query.expired.get(now());
        if (expired) {
          query.settle.run("needs_review", null, null, null, null, expired.id, expired.lease);
          note(get(expired.id), null, "interrupted_delivery");
          return null;
        }
        const due = query.due.get(now());
        if (!due) return null;
        const time = now();
        query.claim.run(randomUUID(), time + 30_000, time, due.id);
        return { ...note(get(due.id)), priorState: due.state, priorAttemptAt: due.last_attempt_at };
      });
    },
    defer(row) {
      return transaction(() => {
        if (query.defer.run(row.priorState, row.priorAttemptAt, row.id, row.lease).changes) {
          note(get(row.id), null, "cms_delivery_paused");
        }
      });
    },
    finish(row, state, { retryAt = null, receipt = null, reason = null } = {}) {
      return transaction(() => {
        unclaimed(row, receipt);
        if (!query.settle.run(state, retryAt, receipt?.id ?? null, receipt?.url ?? null, receipt?.created ?? null, row.id, row.lease).changes) {
          return get(row.id);
        }
        return note(get(row.id), null, reason);
      });
    },
    reconcile(id, version, actor, receipt) {
      return transaction(() => {
        const row = get(id);
        expect(row, version, ["needs_review"]);
        unclaimed(row, receipt);
        query.reconcile.run(receipt.id, receipt.url, receipt.created, id);
        return note(get(id), actor.id, "provider_source_verified");
      });
    },
  };
}
