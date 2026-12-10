import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ShippingError } from "./quotes.mjs";

export const orderId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const phases = ["pending", "packed", "shipped", "delivered"];

export function openFulfillment(path) {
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
  const queue = db.prepare(`SELECT order_id,state,version,method,updated FROM shipments
    WHERE state=? ORDER BY updated DESC,order_id LIMIT 51 OFFSET ?`);
  const create = db.prepare("INSERT OR IGNORE INTO shipments VALUES(?,'pending',1,?,NULL,?)");
  const change = db.prepare("UPDATE shipments SET state=?,version=version+1,tracking=?,updated=? WHERE order_id=? AND version=?");
  return {
    close: () => db.close(),
    queue(state, offset) {
      if (!phases.includes(state) || !Number.isSafeInteger(offset) || offset < 0 || offset > 50_000) {
        throw new ShippingError(400, "Invalid shipment queue filter");
      }
      const rows = queue.all(state, offset);
      return { shipments: rows.slice(0, 50), next_offset: rows.length > 50 && offset + 50 <= 50_000 ? offset + 50 : null };
    },
    get(id) {
      const shipment = get.get(id);
      if (!shipment) throw new ShippingError(404, "Shipment is unavailable");
      return shipment;
    },
    create(id, method) {
      create.run(id, method, Date.now());
      const shipment = get.get(id);
      if (shipment.method !== method) throw new ShippingError(409, "Order has a different shipping method");
      return shipment;
    },
    transition(id, next, version, tracking) {
      const current = this.get(id);
      if (current.version !== version || phases.indexOf(next) !== phases.indexOf(current.state) + 1 ||
          (next === "shipped" && !tracking) || (next !== "shipped" && tracking)) throw new ShippingError(409, "Invalid shipment transition");
      if (!change.run(next, tracking ?? current.tracking, Date.now(), id, version).changes) throw new ShippingError(409, "Shipment changed");
      return this.get(id);
    },
  };
}
