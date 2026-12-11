import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ShippingError } from "./quotes.mjs";

export const orderId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const phases = ["pending", "packed", "shipped", "delivered"];

export function openFulfillment(path, now = Date.now) {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(path, "ax", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = lstatSync(path);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error("Shipping database must be private");
  }
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS shipments(
    order_id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('pending','packed','shipped','delivered')),
    version INTEGER NOT NULL, method TEXT NOT NULL, tracking TEXT, updated INTEGER NOT NULL
  ) WITHOUT ROWID`);
  db.exec("CREATE INDEX IF NOT EXISTS shipments_queue ON shipments(state,updated DESC,order_id)");
  const get = db.prepare("SELECT * FROM shipments WHERE order_id=?");
  const matching = `FROM shipments WHERE state=? AND (? IS NULL OR method=?)
    AND (? IS NULL OR updated>=?) AND (? IS NULL OR updated<?)`;
  const queues = new Map(["recent", "oldest"].map(order => [order, db.prepare(`
    SELECT order_id,state,version,method,updated ${matching}
    ORDER BY updated ${order === "oldest" ? "ASC" : "DESC"},order_id LIMIT ? OFFSET ?`)]));
  const count = db.prepare("SELECT COUNT(*) AS total " + matching);
  const create = db.prepare("INSERT OR IGNORE INTO shipments VALUES(?,'pending',1,?,NULL,?)");
  const change = db.prepare("UPDATE shipments SET state=?,version=version+1,tracking=?,updated=? WHERE order_id=? AND version=?");
  return {
    close: () => db.close(),
    queue(state, offset, { method = null, from = null, until = null, order = "recent", limit = 50, summary = false } = {}) {
      const timestamp = value => value === null || (Number.isSafeInteger(value) && value >= 0);
      if (!phases.includes(state) || !Number.isSafeInteger(offset) || offset < 0 || offset > 50_000 ||
          (method !== null && (typeof method !== "string" || !/^[a-z][a-z0-9_-]{1,33}$/u.test(method))) ||
          !timestamp(from) || !timestamp(until) || (from !== null && until !== null && from >= until) ||
          !queues.has(order) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 || typeof summary !== "boolean") {
        throw new ShippingError(400, "Invalid shipment queue filter");
      }
      const filters = [state, method, method, from, from, until, until];
      const result = {
        shipments: queues.get(order).all(...filters, limit + 1, offset),
        ...(summary && { total: count.get(...filters).total }),
      };
      const next = result.shipments.length > limit && offset + limit <= 50_000 ? offset + limit : null;
      return { ...result, shipments: result.shipments.slice(0, limit), next_offset: next,
        ...(result.shipments.length > limit && next === null && { truncated: true }) };
    },
    get(id) {
      const shipment = get.get(id);
      if (!shipment) throw new ShippingError(404, "Shipment is unavailable");
      return shipment;
    },
    create(id, method) {
      create.run(id, method, now());
      const shipment = get.get(id);
      if (shipment.method !== method) throw new ShippingError(409, "Order has a different shipping method");
      return shipment;
    },
    transition(id, next, version, tracking) {
      const current = this.get(id);
      if (current.version !== version || phases.indexOf(next) !== phases.indexOf(current.state) + 1 ||
          (next === "shipped" && !tracking) || (next !== "shipped" && tracking)) throw new ShippingError(409, "Invalid shipment transition");
      if (!change.run(next, tracking ?? current.tracking, now(), id, version).changes) throw new ShippingError(409, "Shipment changed");
      return this.get(id);
    },
  };
}
