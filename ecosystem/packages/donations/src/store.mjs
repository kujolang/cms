import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DonationError } from "./model.mjs";

const holdTime = 30 * 60 * 1000;

export function openDonations(path, now) {
  const filename = resolve(path);
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(filename, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const file = lstatSync(filename);
  if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077)) {
    throw new Error("Use a private donation SQLite file owned by the service user.");
  }
  const database = new DatabaseSync(filename);
  if (database.prepare("PRAGMA user_version").get().user_version > 1) {
    database.close();
    throw new Error("This donation database requires a newer runtime.");
  }
  database.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS contributions (
      id TEXT PRIMARY KEY, campaign TEXT NOT NULL, purpose TEXT NOT NULL, donor_name TEXT NOT NULL,
      secret_hash TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
      state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, paid_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS receipts (event_id TEXT PRIMARY KEY, contribution_id TEXT NOT NULL REFERENCES contributions(id));
    CREATE INDEX IF NOT EXISTS contribution_campaign ON contributions(campaign,currency,state);
    CREATE INDEX IF NOT EXISTS contribution_history ON contributions(created_at DESC,id DESC);
    PRAGMA user_version=1;
  `);
  const sql = Object.fromEntries(Object.entries({
    get: "SELECT * FROM contributions WHERE id=?",
    hold: "INSERT INTO contributions VALUES(?,?,?,?,?,?,?,'held',?,?,NULL)",
    receipt: "SELECT contribution_id FROM receipts WHERE event_id=?",
    note: "INSERT INTO receipts VALUES (?,?)",
    confirm: "UPDATE contributions SET state=?,paid_at=? WHERE id=?",
    progress: "SELECT COALESCE(SUM(amount_minor),0) AS total_minor,COUNT(*) AS count FROM contributions WHERE campaign=? AND currency=? AND state='paid'",
    history: "SELECT * FROM contributions ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET ?",
    summary: "SELECT (SELECT COUNT(*) FROM contributions WHERE state='paid') AS confirmed,(SELECT COUNT(*) FROM contributions WHERE state='payment_review') AS needs_review",
  }).map(([name, statement]) => [name, database.prepare(statement)]));
  function transaction(work) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  function status(row) {
    return row.state === "held" && row.expires_at <= now() ? "expired" : row.state;
  }
  return {
    status,
    get: (id) => sql.get.get(id),
    totals: (id, currency) => sql.progress.get(id, currency),
    history: (offset) => sql.history.all(offset),
    summary: () => sql.summary.get(),
    close: () => database.close(),
    hold(input) {
      return transaction(() => {
        const prior = sql.get.get(input.id);
        if (prior) {
          if (prior.secret_hash !== input.secret_hash || prior.amount_minor !== input.amount_minor ||
              prior.currency !== input.currency || prior.campaign !== input.campaign || prior.donor_name !== input.donor_name) {
            throw new DonationError("The contribution request has already been used.", 409);
          }
          return prior;
        }
        const created = now();
        sql.hold.run(input.id, input.campaign, input.purpose, input.donor_name, input.secret_hash,
          input.amount_minor, input.currency, created, created + holdTime);
        return sql.get.get(input.id);
      });
    },
    settle(event) {
      return transaction(() => {
        const current = sql.get.get(event.order_id);
        if (!current) throw new DonationError("Contribution not found.", 404);
        if (current.amount_minor !== event.amount_minor || current.currency !== event.currency || event.status !== "paid") {
          throw new DonationError("The verified payment does not match this contribution.", 409);
        }
        const prior = sql.receipt.get(event.event_id);
        if (prior) {
          if (prior.contribution_id !== current.id) throw new DonationError("That payment receipt belongs to another contribution.", 409);
          return current;
        }
        if (current.state === "held") sql.confirm.run(status(current) === "held" ? "paid" : "payment_review", now(), current.id);
        sql.note.run(event.event_id, current.id);
        return sql.get.get(current.id);
      });
    },
  };
}
