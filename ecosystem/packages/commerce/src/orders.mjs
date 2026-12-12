import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CheckoutError } from "./catalog.mjs";

const fingerprint = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");

const cartHash = cart => fingerprint(cart.checkout
  ? [cart.items, cart.checkout]
  : cart.quote ? [cart.items, cart.quote] : cart.items);

export function ordersStore(path, now = Date.now) {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(path, "ax", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const file = lstatSync(path);
    if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077)) throw new Error("Commerce requires a private owned database");
  }
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS stock (sku TEXT PRIMARY KEY, available INTEGER NOT NULL CHECK(available>=0), version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL, request_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('held','paid','cancelled','payment_review')),
      currency TEXT NOT NULL, total_minor INTEGER NOT NULL, placed INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lines (
      order_id TEXT REFERENCES orders(id), sku TEXT REFERENCES stock(sku), product TEXT NOT NULL, label TEXT NOT NULL,
      price_minor INTEGER NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY(order_id,sku)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS order_history ON orders(owner,placed DESC,id);
    CREATE INDEX IF NOT EXISTS order_expiry ON orders(state,expires);
    CREATE TABLE IF NOT EXISTS priced_checkouts (
      order_id TEXT PRIMARY KEY REFERENCES orders(id), plan TEXT NOT NULL, receipt TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS order_shipping_evidence (
      order_id TEXT PRIMARY KEY REFERENCES orders(id),
      has_physical_items INTEGER NOT NULL CHECK(has_physical_items IN (0,1))
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS payment_receipts (event_id TEXT PRIMARY KEY, order_id TEXT REFERENCES orders(id), event_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS refund_receipts (
      refund_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL UNIQUE, order_id TEXT NOT NULL REFERENCES orders(id),
      amount_minor INTEGER NOT NULL CHECK(amount_minor>0), receipt_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS order_refunds ON refund_receipts(order_id);
  `);
  const sql = Object.fromEntries(Object.entries({
    stock: "SELECT sku,available,version FROM stock WHERE sku=?",
    stockList: `SELECT sku,available,version FROM stock
      WHERE (? IS NULL OR substr(sku,1,length(?))=?) AND (? IS NULL OR available<=?)
      ORDER BY CASE WHEN ? THEN available END, sku LIMIT 26 OFFSET ?`,
    stockTotals: `SELECT count(*) AS records, COUNT(CASE WHEN available=0 THEN 1 END) AS unavailable
      FROM stock WHERE (? IS NULL OR substr(sku,1,length(?))=?) AND (? IS NULL OR available<=?)`,
    replaceStock: `INSERT INTO stock(sku,available,version) SELECT ?,?,1 WHERE ?=0 OR EXISTS(SELECT 1 FROM stock WHERE sku=?)
      ON CONFLICT(sku) DO UPDATE SET available=excluded.available,version=version+1 WHERE version=?`,
    reserve: "UPDATE stock SET available=available-?,version=version+1 WHERE sku=? AND available>=?",
    release: "UPDATE stock SET available=available+?,version=version+1 WHERE sku=?",
    order: "SELECT * FROM orders WHERE id=?",
    lines: "SELECT sku,product,label,price_minor,quantity FROM lines WHERE order_id=? ORDER BY sku",
    history: `SELECT o.id, CASE WHEN o.state='held' AND p.order_id IS NOT NULL AND p.receipt IS NULL
      THEN 'pricing_pending' ELSE o.state END AS state, o.currency, o.total_minor, o.placed, o.expires
      FROM orders o LEFT JOIN priced_checkouts p ON o.id=p.order_id WHERE o.owner=? ORDER BY o.placed DESC,o.id LIMIT 51 OFFSET ?`,
    holds: "SELECT COUNT(*) AS total FROM orders WHERE owner=? AND state='held' AND expires>?",
    expiredStock: `SELECT o.id FROM orders o WHERE o.state='held' AND o.expires<=?
      AND ((? IS NULL AND ? IS NULL) OR EXISTS (SELECT 1 FROM lines l WHERE l.order_id=o.id
        AND (? IS NULL OR l.sku IN (SELECT value FROM json_each(?)))
        AND (? IS NULL OR substr(l.sku,1,length(?))=?)))
      ORDER BY o.expires,o.id LIMIT 101`,
    expired: "SELECT id FROM orders WHERE state='held' AND expires<=? ORDER BY expires LIMIT 100",
    addOrder: "INSERT INTO orders VALUES(?,?,?,'held',?,?,?,?)",
    addLine: "INSERT INTO lines VALUES(?,?,?,?,?,?)",
    change: "UPDATE orders SET state=? WHERE id=?",
    pricing: "SELECT plan,receipt FROM priced_checkouts WHERE order_id=?",
    addPricing: "INSERT INTO priced_checkouts VALUES(?,?,NULL)",
    shippingEvidence: "SELECT has_physical_items FROM order_shipping_evidence WHERE order_id=?",
    addShippingEvidence: "INSERT INTO order_shipping_evidence VALUES(?,?)",
    finishPricing: "UPDATE priced_checkouts SET receipt=? WHERE order_id=? AND receipt IS NULL",
    getPayment: "SELECT event_hash,order_id FROM payment_receipts WHERE event_id=?",
    addPayment: "INSERT INTO payment_receipts VALUES(?,?,?)",
    getRefund: "SELECT order_id,receipt_hash FROM refund_receipts WHERE refund_id=? OR provider_id=?",
    addRefund: "INSERT INTO refund_receipts VALUES(?,?,?,?,?)",
    refundTotal: "SELECT COALESCE(SUM(amount_minor),0) AS amount FROM refund_receipts WHERE order_id=?",
  }).map(([name, query]) => [name, db.prepare(query)]));
  function transaction(apply) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = apply(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function summary(row) {
    const { id, state, currency, total_minor, placed, expires } = row;
    const priced = sql.pricing.get(id);
    const refunded_minor = sql.refundTotal.get(id).amount;
    if (!priced) return { id, state, currency, total_minor, refunded_minor, placed, expires, lines: sql.lines.all(id) };
    const plan = JSON.parse(priced.plan);
    return {
      id, state: state === "held" && !priced.receipt ? "pricing_pending" : state,
      currency, total_minor, refunded_minor, placed, expires, lines: sql.lines.all(id),
      pricing: { subtotal_minor: plan.subtotal_minor, discount_minor: plan.discount_minor,
        shipping_minor: plan.shipment?.amount_minor ?? 0, shipment_method: plan.shipment?.method ?? null,
        tax_minor: plan.tax_minor },
    };
  }
  function cancel(row) {
    for (const item of sql.lines.all(row.id)) sql.release.run(item.quantity, item.sku);
    sql.change.run("cancelled", row.id);
  }
  function expireOrder(row) {
    if (row?.state === "held" && row.expires <= now()) { cancel(row); return sql.order.get(row.id); }
    return row;
  }
  return {
    close: () => db.close(),
    stock(sku) { return sql.stock.get(sku); },
    listStock({ prefix, maximum, lowFirst, offset }) {
      const filters = [prefix, prefix, prefix, maximum, maximum];
      return transaction(() => {
        const rows = sql.stockList.all(...filters, Number(lowFirst), offset);
        return { items: rows.slice(0, 25), ...sql.stockTotals.get(...filters),
          next_offset: rows.length === 26 ? offset + 25 : null };
      });
    },
    setStock(sku, available, expectedVersion) {
      if (!sql.replaceStock.run(sku, available, expectedVersion, sku, expectedVersion).changes) {
        throw new CheckoutError(409, "Stock changed; reload before editing");
      }
      return sql.stock.get(sku);
    },
    reconcileStock({ skus = null, prefix = null } = {}) {
      const exact = skus && JSON.stringify(skus);
      const pending = transaction(() => {
        const rows = sql.expiredStock.all(now(), exact, prefix, exact, exact, prefix, prefix, prefix);
        for (const row of rows.slice(0, 100)) cancel(row);
        return rows.length > 100;
      });
      if (pending) throw new CheckoutError(503, "Inventory expiry is still reconciling; retry shortly");
    },
    expire() {
      return transaction(() => {
        const rows = sql.expired.all(now());
        for (const row of rows) cancel(row);
        return rows.length;
      });
    },
    replay(cart, user) {
      const row = sql.order.get(cart.request_id);
      if (!row) return null;
      if (row.owner !== user || row.request_hash !== cartHash(cart)) throw new CheckoutError(409, "Checkout request was already used");
      return transaction(() => summary(expireOrder(sql.order.get(row.id))));
    },
    create(cart, user, selections, pricing) {
      const currency = selections[0].currency;
      if (selections.some(item => item.currency !== currency)) throw new CheckoutError(400, "Use one currency per order");
      const total = pricing?.total_minor ?? selections.reduce((sum, item) => sum + item.price_minor * item.quantity, 0);
      return transaction(() => {
        const prior = sql.order.get(cart.request_id);
        if (prior) {
          if (prior.owner !== user || prior.request_hash !== cartHash(cart)) throw new CheckoutError(409, "Checkout request was already used");
          return { reused: true, ...summary(expireOrder(prior)) };
        }
        const placed = now();
        if (sql.holds.get(user, placed).total >= 5) throw new CheckoutError(429, "Too many open reservations");
        for (const item of selections) {
          if (!sql.reserve.run(item.quantity, item.sku, item.quantity).changes) throw new CheckoutError(409, "Requested stock is unavailable");
        }
        sql.addOrder.run(cart.request_id, user, cartHash(cart), currency, total, placed, placed + 1_800_000);
        for (const item of selections) sql.addLine.run(cart.request_id, item.sku, item.product, item.label, item.price_minor, item.quantity);
        sql.addShippingEvidence.run(cart.request_id, selections.some(item => item.kind === "physical") ? 1 : 0);
        if (pricing) sql.addPricing.run(cart.request_id, JSON.stringify(pricing));
        return { reused: false, ...summary(sql.order.get(cart.request_id)) };
      });
    },
    pendingPricing(id) {
      const row = sql.pricing.get(id);
      return row && !row.receipt ? JSON.parse(row.plan) : null;
    },
    confirmPricing(id, receipt) {
      return transaction(() => {
        const row = expireOrder(sql.order.get(id));
        if (row?.state !== "held") throw new CheckoutError(409, "The inventory hold expired");
        sql.finishPricing.run(JSON.stringify(receipt), id);
        return summary(row);
      });
    },
    failPricing(id) {
      return transaction(() => {
        const row = sql.order.get(id);
        const pricing = sql.pricing.get(id);
        if (row?.state === "held" && pricing && !pricing.receipt) cancel(row);
      });
    },
    history(user, offset) { return this.historyPage(user, offset).orders; },
    historyPage(user, offset) {
      return transaction(() => {
        const rows = sql.history.all(user, offset);
        const orders = rows.slice(0, 50);
        const time = now();
        for (const row of orders) {
          if ((row.state === "held" || row.state === "pricing_pending") && row.expires <= time) {
            cancel(row);
            row.state = "cancelled";
          }
        }
        return { orders, offset, next_offset: rows.length > 50 && offset + 50 <= 9999 ? offset + 50 : null,
          ...(rows.length > 50 && offset + 50 > 9999 && { truncated: true }),
        };
      });
    },
    order(id, user) {
      const record = sql.order.get(id);
      if (!record || (user !== undefined && record.owner !== user)) throw new CheckoutError(404, "Order not found");
      return transaction(() => summary(expireOrder(sql.order.get(record.id))));
    },
    fulfillment(id) {
      return transaction(() => {
        const row = expireOrder(sql.order.get(id));
        if (!row) throw new CheckoutError(404, "Order not found");
        const priced = sql.pricing.get(id);
        const confirmed = priced?.receipt ? JSON.parse(priced.plan) : null;
        const method = confirmed?.shipment?.method ?? null;
        const evidence = sql.shippingEvidence.get(id);
        // Older confirmed checkouts only stored a shipment when physical lines were present.
        const physical = evidence ? evidence.has_physical_items === 1 : confirmed ? method !== null : null;
        return { order_id: id, status: row.state, has_physical_items: physical, shipping_method: method,
          fully_refunded: sql.refundTotal.get(id).amount >= row.total_minor };
      });
    },
    cancel(id, user) {
      return transaction(() => {
        const row = sql.order.get(id);
        if (!row || row.owner !== user) throw new CheckoutError(404, "Order not found");
        const pricing = sql.pricing.get(id);
        if (row.state === "held" && pricing && !pricing.receipt) throw new CheckoutError(409, "Wait for checkout pricing to finish");
        if (row.state === "held") cancel(row);
        else if (row.state !== "cancelled") throw new CheckoutError(409, "Only unpaid reservations can be cancelled");
        return summary(sql.order.get(id));
      });
    },
    recordRefund(receipt) {
      return transaction(() => {
        const { refund_id, provider_refund_id, order_id, amount_minor, currency, status } = receipt;
        const signature = fingerprint([refund_id, provider_refund_id, order_id, amount_minor, currency, status]);
        const known = sql.getRefund.get(refund_id, provider_refund_id);
        if (known?.receipt_hash === signature) return summary(sql.order.get(known.order_id));
        if (known) throw new CheckoutError(409, "Refund receipt differs from its original evidence");
        const order = sql.order.get(order_id);
        if (!order) throw new CheckoutError(404, "Order not found");
        if (!["paid", "payment_review"].includes(order.state) || order.currency !== currency ||
            sql.refundTotal.get(order.id).amount + amount_minor > order.total_minor) {
          throw new CheckoutError(409, "Verified refund does not match an available paid balance");
        }
        sql.addRefund.run(refund_id, provider_refund_id, order.id, amount_minor, signature);
        return summary(order);
      });
    },
    settle(event) {
      return transaction(() => {
        const existing = sql.getPayment.get(event.event_id);
        const signature = fingerprint(event);
        if (existing?.event_hash === signature) return summary(sql.order.get(existing.order_id));
        if (existing) throw new CheckoutError(409, "Payment receipt differs from its original event");
        const row = expireOrder(sql.order.get(event.order_id));
        if (!row) throw new CheckoutError(404, "Order not found");
        const pricing = sql.pricing.get(row.id);
        if (pricing && !pricing.receipt) throw new CheckoutError(409, "Checkout totals are not committed");
        if (row.currency !== event.currency || row.total_minor !== event.amount_minor) throw new CheckoutError(409, "Verified payment does not match the order");
        if (row.state === "held") sql.change.run("paid", row.id);
        if (row.state === "cancelled") sql.change.run("payment_review", row.id);
        sql.addPayment.run(event.event_id, row.id, signature);
        return summary(sql.order.get(row.id));
      });
    },
  };
}
