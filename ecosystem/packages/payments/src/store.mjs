import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PaymentError } from "./contracts.mjs";
import { openRecurring } from "./recurring.mjs";

export function checkoutStatus(session) {
  return session.payment_status === "paid" ? "paid" :
    session.status === "expired" ? "expired" : session.status === "complete" ? "pending" : "open";
}

const terminalRefund = new Set(["succeeded", "failed", "canceled"]);

export function openPayments(path, recurring = false) {
  const filename = resolve(path);
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(filename, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const file = lstatSync(filename);
  if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077)) {
    throw new Error("Use a private SQLite file owned by the payment service.");
  }
  const database = new DatabaseSync(filename);
  const version = database.prepare("PRAGMA user_version").get().user_version;
  if (version > 2) {
    database.close();
    throw new Error("This payments database requires a newer runtime.");
  }
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 2500;
    CREATE TABLE IF NOT EXISTS payments(
      order_id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL UNIQUE, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
      status TEXT NOT NULL, created_at INTEGER NOT NULL, session_id TEXT UNIQUE, intent_id TEXT UNIQUE, checkout_url TEXT
    );
    CREATE TABLE IF NOT EXISTS event_receipts(
      event_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, processed_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS paid_outbox(
      checkout_id TEXT PRIMARY KEY REFERENCES payments(checkout_id), event_id TEXT UNIQUE NOT NULL,
      delivery TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE TABLE IF NOT EXISTS refunds(
      request_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES payments(order_id), amount_minor INTEGER NOT NULL,
      status TEXT NOT NULL, created_at INTEGER NOT NULL, provider_id TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS refunds_order ON refunds(order_id);
    CREATE TABLE IF NOT EXISTS refund_outbox(
      request_id TEXT PRIMARY KEY REFERENCES refunds(request_id), delivery TEXT NOT NULL DEFAULT 'pending'
    );
    INSERT OR IGNORE INTO refund_outbox (request_id)
      SELECT request_id FROM refunds WHERE status='succeeded' AND provider_id IS NOT NULL;
  `);

  const queries = Object.fromEntries(Object.entries({
    order: "SELECT * FROM payments WHERE order_id=?",
    session: "SELECT * FROM payments WHERE session_id=?",
    checkout: "SELECT * FROM payments WHERE checkout_id=?",
    reserve: "INSERT INTO payments (order_id,checkout_id,amount_minor,currency,status,created_at) VALUES (?,?,?,?,'creating',?)",
    observe: "UPDATE payments SET session_id=?,intent_id=?,status=?,checkout_url=? WHERE order_id=?",
    paid: "INSERT INTO paid_outbox (checkout_id,event_id) VALUES (?,?) ON CONFLICT(checkout_id) DO NOTHING",
    outbox: "SELECT event_id,delivery FROM paid_outbox WHERE checkout_id=?",
    delivered: "UPDATE paid_outbox SET delivery=? WHERE checkout_id=? AND delivery='pending'",
    event: "SELECT * FROM event_receipts WHERE event_id=?",
    receive: "INSERT INTO event_receipts VALUES (?,?,?)",
    refund: "SELECT * FROM refunds WHERE request_id=?",
    reservedRefund: "SELECT COALESCE(SUM(amount_minor),0) AS amount FROM refunds WHERE order_id=? AND status NOT IN ('failed','canceled')",
    insertRefund: "INSERT INTO refunds (request_id,order_id,amount_minor,status,created_at) VALUES (?,?,?,'creating',?)",
    putRefund: "UPDATE refunds SET provider_id=?,status=? WHERE request_id=?",
    queueRefund: "INSERT OR IGNORE INTO refund_outbox (request_id) VALUES (?)",
    refundDelivery: "SELECT delivery FROM refund_outbox WHERE request_id=?",
    refundDelivered: "UPDATE refund_outbox SET delivery='delivered' WHERE request_id=? AND delivery='pending'",
    reconciliation: `WITH unresolved AS (
      SELECT 'payment' AS kind, p.order_id AS reference, p.order_id, p.status, o.delivery, p.created_at
      FROM payments p LEFT JOIN paid_outbox o ON o.checkout_id=p.checkout_id
      WHERE p.status IN ('creating','pending') OR o.delivery IN ('pending','payment_review')
      UNION ALL SELECT 'refund', r.request_id, r.order_id, r.status, o.delivery, r.created_at
      FROM refunds r LEFT JOIN refund_outbox o ON o.request_id=r.request_id
      WHERE r.status IN ('creating','pending','requires_action') OR o.delivery='pending')
      SELECT * FROM unresolved WHERE (? IS NULL OR kind=?) AND (? IS NULL OR order_id=?)
        AND (? IS NULL OR delivery=?) AND (? IS NULL OR created_at<?)
      ORDER BY CASE WHEN ? THEN -created_at ELSE created_at END, kind, reference LIMIT 26 OFFSET ?`,
    scope: `SELECT
      (SELECT COUNT(*) FROM payments WHERE status NOT IN ('paid','expired')) AS incomplete,
      (SELECT COUNT(*) FROM payments WHERE status='paid') AS paid,
      (SELECT COUNT(*) FROM paid_outbox WHERE delivery='pending') AS undelivered,
      ((SELECT COUNT(*) FROM refunds WHERE status IN ('creating','pending','requires_action')) +
        (SELECT COUNT(*) FROM refund_outbox WHERE delivery='pending')) AS pending_refunds`,
  }).map(([name, sql]) => [name, database.prepare(sql)]));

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

  const monthly = transaction(() => {
    const activeVersion = database.prepare("PRAGMA user_version").get().user_version;
    if (activeVersion > 2) throw new Error("This payments database requires a newer runtime.");
    const ledger = recurring ? openRecurring(database, transaction) : undefined;
    database.exec("PRAGMA user_version = " + Math.max(activeVersion, recurring ? 2 : 1));
    return ledger;
  });
  return {
    ...(monthly && { recurring: monthly }),
    order: (id) => queries.order.get(id),
    bySession: (id) => queries.session.get(id),
    byCheckout: (id) => queries.checkout.get(id),
    event: (id) => queries.event.get(id),
    outbox: (id) => queries.outbox.get(id),
    delivered: (id, state) => queries.delivered.run(state, id),
    summary: () => queries.scope.get(),
    reconciliation: ({ offset, kind, orderId, delivery, before, latest }) =>
      queries.reconciliation.all(kind, kind, orderId, orderId, delivery, delivery, before, before, Number(latest), offset),
    refund: (id) => queries.refund.get(id),
    refundDelivery: (id) => queries.refundDelivery.get(id)?.delivery,
    refundDelivered: (id) => queries.refundDelivered.run(id),
    close: () => database.close(),

    reserveOrder(orderId, amount, currency, time) {
      return transaction(() => {
        const existing = queries.order.get(orderId);
        if (existing) {
          if (existing.amount_minor !== amount || existing.currency !== currency) {
            throw new PaymentError("The held order changed after its checkout was reserved.", 409);
          }
          return existing;
        }
        queries.reserve.run(orderId, randomUUID(), amount, currency, time);
        return queries.order.get(orderId);
      });
    },

    observeOrder(orderId, session, checkoutUrl, event, time) {
      return transaction(() => {
        const current = queries.order.get(orderId);
        if (event) {
          const receipt = queries.event.get(event.id);
          if (receipt) {
            if (receipt.session_id !== session.id) throw new PaymentError("Conflicting signed Stripe event reference.", 409);
            return current;
          }
        }
        if (current.session_id && session.id !== current.session_id ||
            current.intent_id && session.payment_intent && session.payment_intent !== current.intent_id) {
          throw new PaymentError("Stripe returned a different payment reference.", 409);
        }
        const observed = checkoutStatus(session);
        const status = current.status === "paid" || current.status === "expired" && observed !== "paid" ||
          current.status === "pending" && observed === "open" ? current.status : observed;
        const intent = typeof session.payment_intent === "string" ? session.payment_intent : null;
        if (current.intent_id && intent && current.intent_id !== intent) {
          throw new PaymentError("Stripe returned a different payment intent for the recorded checkout.", 409);
        }
        queries.observe.run(session.id, intent ?? current.intent_id, status, status === "open" ? checkoutUrl ?? current.checkout_url : null, orderId);
        if (status === "paid") queries.paid.run(current.checkout_id, randomUUID());
        if (event) queries.receive.run(event.id, session.id, time);
        return queries.order.get(orderId);
      });
    },

    reserveRefund(orderId, requestId, amount, time) {
      return transaction(() => {
        const payment = queries.order.get(orderId);
        if (!payment || payment.status !== "paid" || !payment.intent_id) {
          throw new PaymentError("Only a verified paid order can be refunded.", 409);
        }
        const other = queries.refund.get(requestId);
        if (other) {
          if (other.order_id !== orderId || other.amount_minor !== amount) throw new PaymentError("Refund idempotency key conflicts.", 409);
          return other;
        }
        if (queries.reservedRefund.get(orderId).amount + amount > payment.amount_minor) {
          throw new PaymentError("The refund exceeds the available paid balance.", 409);
        }
        queries.insertRefund.run(requestId, orderId, amount, time);
        return queries.refund.get(requestId);
      });
    },

    observeRefund(requestId, response) {
      return transaction(() => {
        const row = queries.refund.get(requestId);
        if (row.provider_id && row.provider_id !== response.id) throw new PaymentError("Stripe returned a different refund reference.", 409);
        if (terminalRefund.has(row.status)) {
          if (terminalRefund.has(response.status) && response.status !== row.status) {
            throw new PaymentError("Refund has conflicting terminal observations.", 409);
          }
          return row;
        }
        queries.putRefund.run(response.id, response.status, requestId);
        if (response.status === "succeeded") queries.queueRefund.run(requestId);
        return queries.refund.get(requestId);
      });
    },
  };
}
