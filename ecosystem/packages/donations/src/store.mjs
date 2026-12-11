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
  if (database.prepare("PRAGMA user_version").get().user_version > 2) {
    database.close();
    throw new Error("This donation database requires a newer runtime.");
  }
  database.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=2500;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS contributions (
      id TEXT PRIMARY KEY, campaign TEXT NOT NULL, purpose TEXT NOT NULL, donor_name TEXT NOT NULL,
      secret_hash TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
      state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, paid_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS receipts (event_id TEXT PRIMARY KEY, contribution_id TEXT NOT NULL REFERENCES contributions(id));
    CREATE TABLE IF NOT EXISTS monthly_agreements (contribution_id TEXT PRIMARY KEY REFERENCES contributions(id));
    CREATE TABLE IF NOT EXISTS monthly_invoices (
      invoice_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES monthly_agreements(contribution_id),
      payment_intent TEXT NOT NULL UNIQUE, period_start INTEGER NOT NULL, period_end INTEGER NOT NULL,
      paid_at INTEGER NOT NULL, UNIQUE(order_id,period_start)
    );
    CREATE INDEX IF NOT EXISTS contribution_campaign ON contributions(campaign,currency,state);
    CREATE INDEX IF NOT EXISTS contribution_history ON contributions(created_at DESC,id DESC);
    PRAGMA user_version=2;
    COMMIT;
  `);
  const sql = Object.fromEntries(Object.entries({
    get: "SELECT * FROM contributions WHERE id=?",
    hold: "INSERT INTO contributions VALUES(?,?,?,?,?,?,?,'held',?,?,NULL)",
    receipt: "SELECT contribution_id FROM receipts WHERE event_id=?",
    note: "INSERT INTO receipts VALUES (?,?)",
    confirm: "UPDATE contributions SET state=?,paid_at=? WHERE id=?",
    agreement: "SELECT contribution_id FROM monthly_agreements WHERE contribution_id=?",
    createAgreement: "INSERT INTO monthly_agreements VALUES(?)",
    invoice: "SELECT * FROM monthly_invoices WHERE invoice_id=?",
    invoiceHistory: "SELECT invoice_id,period_start,period_end,paid_at FROM monthly_invoices WHERE order_id=? ORDER BY period_start DESC LIMIT 24",
    invoiceRecord: "INSERT OR IGNORE INTO monthly_invoices VALUES (?,?,?,?,?,?)",
    invoiceOverlap: "SELECT invoice_id FROM monthly_invoices WHERE order_id=? AND period_start<? AND period_end>?",
    monthlyProgress: "SELECT COALESCE(SUM(c.amount_minor),0) AS total_minor,COUNT(*) AS count FROM monthly_invoices i JOIN contributions c ON c.id=i.order_id WHERE c.campaign=? AND c.currency=?",
    progress: "SELECT COALESCE(SUM(amount_minor),0) AS total_minor,COUNT(*) AS count FROM contributions WHERE campaign=? AND currency=? AND state='paid'",
    history: `WITH ledger AS (
      SELECT c.*, a.contribution_id IS NOT NULL AS recurring,
        CASE WHEN EXISTS (SELECT 1 FROM monthly_invoices i WHERE i.order_id=c.id) THEN 'paid'
             WHEN c.state='held' AND c.expires_at<=? THEN 'expired' ELSE c.state END AS current_state
        FROM contributions c LEFT JOIN monthly_agreements a ON a.contribution_id=c.id
        WHERE (? IS NULL OR c.campaign=?) AND (? IS NULL OR c.currency=?)
          AND (? IS NULL OR c.created_at>=?) AND (? IS NULL OR c.created_at<?)
      )
      SELECT * FROM ledger WHERE (? IS NULL OR recurring=?) AND (? IS NULL OR current_state=?)
      ORDER BY created_at DESC,id DESC LIMIT 26 OFFSET ?`,
    summary: "SELECT ((SELECT COUNT(*) FROM contributions WHERE state='paid') + (SELECT COUNT(*) FROM monthly_invoices)) AS confirmed,(SELECT COUNT(*) FROM contributions WHERE state='payment_review') AS needs_review",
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
    totals(id, currency) {
      const one = sql.progress.get(id, currency);
      const recurring = sql.monthlyProgress.get(id, currency);
      return { total_minor: one.total_minor + recurring.total_minor, count: one.count + recurring.count };
    },
    monthly: (id) => Boolean(sql.agreement.get(id)),
    invoices: (id) => sql.invoiceHistory.all(id),
    history(offset, { campaign = null, currency = null, from = null, until = null, interval = null, state = null } = {}) {
      const recurring = interval === null ? null : Number(interval === "month");
      const rows = sql.history.all(now(), campaign, campaign, currency, currency, from, from, until, until,
        recurring, recurring, state, state, offset);
      const next = rows.length > 25 ? offset + 25 : null;
      return { rows: rows.slice(0, 25), next_offset: next !== null && next <= 10_000 ? next : null,
        ...(next !== null && next > 10_000 && { truncated: true }) };
    },
    summary: () => sql.summary.get(),
    close: () => database.close(),
    hold(input) {
      return transaction(() => {
        const prior = sql.get.get(input.id);
        if (prior) {
          if (prior.secret_hash !== input.secret_hash || prior.amount_minor !== input.amount_minor ||
              prior.currency !== input.currency || prior.campaign !== input.campaign || prior.donor_name !== input.donor_name ||
              Boolean(sql.agreement.get(input.id)) !== Boolean(input.monthly)) {
            throw new DonationError("The contribution request has already been used.", 409);
          }
          return prior;
        }
        const created = now();
        sql.hold.run(input.id, input.campaign, input.purpose, input.donor_name, input.secret_hash,
          input.amount_minor, input.currency, created, created + holdTime);
        if (input.monthly) sql.createAgreement.run(input.id);
        return sql.get.get(input.id);
      });
    },
    settle(event) {
      return transaction(() => {
        const current = sql.get.get(event.order_id);
        if (!current) throw new DonationError("Contribution not found.", 404);
        if (current.amount_minor !== event.amount_minor || current.currency !== event.currency || event.status !== "paid" ||
            sql.agreement.get(current.id)) {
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
    settleInvoice(event) {
      return transaction(() => {
        const matching = { invoice_id: event.invoice_id, order_id: event.order_id, payment_intent: event.payment_intent,
          period_start: event.period_start, period_end: event.period_end, paid_at: event.paid_at };
        const current = sql.get.get(event.order_id);
        const prior = sql.invoice.get(event.invoice_id);
        if (!current || !sql.agreement.get(current.id) || current.amount_minor !== event.amount_minor || current.currency !== event.currency ||
            prior && Object.keys(matching).some(key => matching[key] !== prior[key])) {
          throw new DonationError("The verified invoice does not match this agreement.", 409);
        }
        if (!prior && (sql.invoiceOverlap.get(event.order_id, event.period_end, event.period_start) ||
            !sql.invoiceRecord.run(event.invoice_id, event.order_id, event.payment_intent, event.period_start,
              event.period_end, event.paid_at).changes)) throw new DonationError("That billing period or payment is already recorded.", 409);
        return { order_id: current.id, invoice_id: event.invoice_id, status: "paid" };
      });
    },
  };
}
