import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AutomationError } from "./contracts.mjs";

export function automationStore(path, now) {
  const file = resolve(path);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(file, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077) throw new Error("Use a private SQLite file.");
  const db = new DatabaseSync(file);
  if (db.prepare("PRAGMA user_version").get().user_version > 1) {
    db.close();
    throw new Error("Automation SQLite state requires a newer runtime.");
  }
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,digest TEXT NOT NULL,entry_id INTEGER NOT NULL,trigger TEXT NOT NULL,
      content_type TEXT NOT NULL,slug TEXT NOT NULL,entry_status TEXT NOT NULL,occurred_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,event_id TEXT NOT NULL REFERENCES events(id),rule TEXT NOT NULL,action TEXT NOT NULL,
      state TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,next_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,claim TEXT,version TEXT,report TEXT,actor INTEGER,
      UNIQUE(event_id,rule)
    );
    CREATE INDEX IF NOT EXISTS due_runs ON runs(state,next_at);
    CREATE TABLE IF NOT EXISTS history (
      sequence INTEGER PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),state TEXT NOT NULL,
      at INTEGER NOT NULL, actor INTEGER, details TEXT
    );
    CREATE INDEX IF NOT EXISTS run_history ON history(run_id,sequence);
    PRAGMA user_version=1;
  `);
  const sql = Object.fromEntries(Object.entries({
    event: "SELECT * FROM events WHERE id=?",
    eventInsert: "INSERT INTO events VALUES(?,?,?,?,?,?,?,?)",
    seen: "SELECT id FROM runs WHERE event_id=? ORDER BY rowid",
    enqueue: "INSERT INTO runs(id,event_id,rule,action,state,created_at,updated_at,next_at) VALUES(?,?,?,?,'queued',?,?,?)",
    get: "SELECT r.*,e.entry_id,e.trigger,e.content_type,e.slug,e.entry_status FROM runs r JOIN events e ON e.id=r.event_id WHERE r.id=?",
    due: "SELECT id,state,attempts FROM runs WHERE state IN ('queued','running','approved','applying') AND next_at<=? ORDER BY next_at,created_at,id LIMIT 1",
    lease: "UPDATE runs SET state=?,attempts=attempts+1,claim=?,next_at=?,updated_at=? WHERE id=?",
    finish: "UPDATE runs SET state=?,next_at=?,updated_at=?,claim=NULL,version=COALESCE(?,version),report=COALESCE(?,report) WHERE id=? AND claim=?",
    decision: "UPDATE runs SET state=?,actor=?,next_at=?,updated_at=?,attempts=0 WHERE id=? AND state='awaiting_approval'",
    audit: "INSERT INTO history(run_id,state,at,actor,details) VALUES(?,?,?,?,?)",
    history: "SELECT state,at,actor,details FROM history WHERE run_id=? ORDER BY sequence LIMIT 100",
    list: "SELECT id,event_id,rule,action,state,updated_at FROM runs ORDER BY created_at DESC,id LIMIT 25 OFFSET ?",
    runPage: `SELECT id,event_id,rule,action,state,updated_at,
      CASE WHEN state IN ('queued','approved','running','applying') THEN next_at ELSE NULL END AS due_at
      FROM runs WHERE (? IS NULL OR state=?) AND (? IS NULL OR rule=?) ORDER BY created_at DESC,id LIMIT 26 OFFSET ?`,
    historyPage: "SELECT sequence,state,at,actor,details FROM history WHERE run_id=? AND sequence>? ORDER BY sequence LIMIT 26",
    counts: `SELECT COALESCE(SUM(state IN ('queued','running','approved','applying')),0) AS queued,
      COALESCE(SUM(state='awaiting_approval'),0) AS pending_approval,
      COALESCE(SUM(state='completed'),0) AS completed,COALESCE(SUM(state='failed'),0) AS failed FROM runs`,
  }).map(([name, query]) => [name, db.prepare(query)]));
  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function record(id, state, details = null, actor = null) { sql.audit.run(id, state, now(), actor, details); }
  return {
    get: (id) => sql.get.get(id),
    list: (offset) => sql.list.all(offset),
    runPage(offset,state,rule) {
      const rows=sql.runPage.all(state,state,rule,rule,offset);
      const hasMore = rows.length > 25;
      return { items: rows.slice(0, 25), offset,
        next_offset: hasMore && offset < 100_000 ? offset + 25 : null,
        ...(hasMore && offset === 100_000 && { truncated: true }) };
    },
    historyPage(id,after) {
      if (!sql.get.get(id)) throw new AutomationError(404,"Automation run not found.");
      const rows=sql.historyPage.all(id,after);
      const items=rows.slice(0,25);
      return {items,checkpoint:items.at(-1)?.sequence??after,has_more:rows.length>25};
    },
    history: (id) => sql.history.all(id),
    hasDue: () => Boolean(sql.due.get(now())),
    summary: () => sql.counts.get(),
    close: () => db.close(),
    add(event, rules) {
      return transaction(() => {
        const prior = sql.event.get(event.id);
        if (prior) {
          if (prior.digest !== event.digest) throw new AutomationError(409, "Conflicting CMS event reference.");
          return { replay: true, run_ids: sql.seen.all(event.id).map((row) => row.id) };
        }
        sql.eventInsert.run(event.id,event.digest,event.entry_id,event.type,event.content_type,event.slug,event.status,event.occurred_at);
        const run_ids = rules.map((rule) => {
          const id = randomUUID();
          const time = now();
          sql.enqueue.run(id, event.id, rule.key, rule.action, time, time, time);
          record(id, "queued");
          return id;
        });
        return { replay: false, run_ids };
      });
    },
    claim() {
      return transaction(() => {
        const item = sql.due.get(now());
        if (!item) return null;
        const mode = ["queued", "running"].includes(item.state) ? "running" : "applying";
        const token = randomUUID();
        sql.lease.run(mode, token, now() + 90_000, now(), item.id);
        record(item.id, mode);
        return sql.get.get(item.id);
      });
    },
    finish(row, state, { version = null, report = null, details = null, retryAt = 0 } = {}) {
      return transaction(() => {
        if (!sql.finish.run(state, retryAt, now(), version, report ? JSON.stringify(report) : null, row.id, row.claim).changes) return false;
        record(row.id, state, details);
        return true;
      });
    },
    decide(id, decision, version, actor) {
      return transaction(() => {
        const row = sql.get.get(id);
        if (!row) throw new AutomationError(404, "Automation run not found.");
        if (row.version !== version || row.state !== "awaiting_approval") {
          throw new AutomationError(409, "Review the current proposal before deciding.");
        }
        const state = decision === "approve" ? "approved" : "rejected";
        sql.decision.run(state, actor, now(), now(), id);
        record(id, state, null, actor);
        return sql.get.get(id);
      });
    },
  };
}
