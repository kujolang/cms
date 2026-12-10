import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const maximumOpenClaims = 20;
const boundedInteger = (value, minimum, maximum) => Number.isSafeInteger(value) && value >= minimum && value <= maximum;

export class ClaimError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const unavailable = () => new ClaimError(404, "Download unavailable");
const exhausted = () => new ClaimError(429, "Download limit reached");

export function claimStore(configuration, identity, now = Date.now) {
  if (!configuration || typeof configuration !== "object" ||
      Object.keys(configuration).some(key => !["database_path", "ttl_seconds", "max_downloads"].includes(key)) ||
      typeof configuration.database_path !== "string" || !configuration.database_path.trim() ||
      !boundedInteger(configuration.ttl_seconds, 15, 900) || !boundedInteger(configuration.max_downloads, 1, 100)) {
    throw new Error("Configure a private claims database, a 15–900 second TTL and a 1–100 delivery limit.");
  }
  const { ttl_seconds, max_downloads } = configuration;
  const path = resolve(configuration.database_path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error("Download policy requires a private owned SQLite file.");
  const database = new DatabaseSync(path);
  if (database.prepare("PRAGMA user_version").get().user_version > 1) {
    database.close();
    throw new Error("This download policy database requires a newer runtime.");
  }
  database.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS origin_scope (id INTEGER PRIMARY KEY CHECK(id=1), identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY, buyer INTEGER NOT NULL, order_id TEXT NOT NULL, file_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, expiry INTEGER NOT NULL, delivered_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS download_history ON claims (buyer,delivered_at DESC,id) WHERE delivered_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS download_limits ON claims (buyer,order_id,file_key,delivered_at);
    CREATE INDEX IF NOT EXISTS expiring_claims ON claims (expiry) WHERE delivered_at IS NULL;
    PRAGMA user_version=1;
  `);
  database.prepare("INSERT OR IGNORE INTO origin_scope VALUES (1,?)").run(identity);
  if (database.prepare("SELECT identity FROM origin_scope WHERE id=1").get().identity !== identity) {
    database.close();
    throw new Error("Claims database belongs to another CMS or Commerce origin.");
  }

  const statements = Object.fromEntries(Object.entries({
    clearExpired: "DELETE FROM claims WHERE delivered_at IS NULL AND expiry<=?",
    find: "SELECT * FROM claims WHERE id=? AND buyer=? AND expiry>? AND delivered_at IS NULL",
    reusable: `SELECT * FROM claims WHERE buyer=? AND order_id=? AND file_key=? AND fingerprint=?
      AND expiry>? AND delivered_at IS NULL ORDER BY expiry DESC LIMIT 1`,
    available: "SELECT COUNT(*) AS total FROM claims WHERE buyer=? AND delivered_at IS NULL AND expiry>?",
    delivered: "SELECT COUNT(*) AS total FROM claims WHERE buyer=? AND order_id=? AND file_key=? AND delivered_at IS NOT NULL",
    create: "INSERT INTO claims VALUES (?,?,?,?,?,?,NULL)",
    consume: "UPDATE claims SET delivered_at=? WHERE id=? AND delivered_at IS NULL",
    cancel: "DELETE FROM claims WHERE id=? AND buyer=? AND expiry>? AND delivered_at IS NULL",
    history: `SELECT id AS claim_id,order_id,file_key,delivered_at FROM claims
      WHERE buyer=? AND delivered_at IS NOT NULL AND (? IS NULL OR order_id=?) AND (? IS NULL OR file_key=?)
        AND (? IS NULL OR delivered_at>=?) AND (? IS NULL OR delivered_at<?) ORDER BY delivered_at DESC,id LIMIT 26 OFFSET ?`,
  }).map(([name, sql]) => [name, database.prepare(sql)]));
  function transaction(run) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const value = run();
      database.exec("COMMIT");
      return value;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  function remainder(buyer, order, file) {
    return Math.max(0, max_downloads - statements.delivered.get(buyer, order, file).total);
  }
  return {
    close: () => database.close(),
    history: (buyer, offset, { orderId, fileKey, from, before }) =>
      statements.history.all(buyer, orderId, orderId, fileKey, fileKey, from, from, before, before, offset),
    find: (id, buyer) => statements.find.get(id, buyer, now()),
    cancel: (id, buyer) => statements.cancel.run(id, buyer, now()).changes === 1,
    issue(buyer, order, file, fingerprint) {
      return transaction(() => {
        const time = now();
        statements.clearExpired.run(time);
        const remaining = remainder(buyer, order, file);
        if (!remaining) throw exhausted();
        const prior = statements.reusable.get(buyer, order, file, fingerprint, time);
        if (prior) return { id: prior.id, expiry: prior.expiry, remaining };
        if (statements.available.get(buyer, time).total >= maximumOpenClaims) {
          throw new ClaimError(429, "Too many open download links");
        }
        const id = randomUUID();
        const expiry = time + ttl_seconds * 1000;
        statements.create.run(id, buyer, order, file, fingerprint, expiry);
        return { id, expiry, remaining };
      });
    },
    consume(id, buyer, fingerprint) {
      return transaction(() => {
        const time = now();
        const claim = statements.find.get(id, buyer, time);
        if (!claim || claim.fingerprint !== fingerprint) throw unavailable();
        if (!remainder(buyer, claim.order_id, claim.file_key)) throw exhausted();
        statements.consume.run(time, id);
      });
    },
  };
}
