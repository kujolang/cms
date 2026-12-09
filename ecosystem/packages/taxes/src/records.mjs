import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TaxError, hash } from "./quotes.mjs";

export function openTaxRecords(path) {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(path, "ax", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = lstatSync(path);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error("Tax records require a private file");
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=2500");
  db.exec("CREATE TABLE IF NOT EXISTS tax_records(id TEXT PRIMARY KEY, input_hash TEXT, snapshot TEXT, created_at INTEGER) WITHOUT ROWID");
  const insert = db.prepare("INSERT OR IGNORE INTO tax_records VALUES(?,?,?,?)");
  const select = db.prepare("SELECT * FROM tax_records WHERE id=?");
  function view(row) {
    return { transaction_id: row.id, created_at: row.created_at, calculation: JSON.parse(row.snapshot) };
  }
  return {
    close: () => db.close(),
    get(id) {
      const existing = select.get(id);
      if (!existing) throw new TaxError(404, "Tax transaction is unavailable");
      return view(existing);
    },
    async commit(id, input, expected, calculate) {
      const quoteKey = hash([input, expected]);
      const stored = select.get(id);
      if (stored) {
        if (stored.input_hash !== quoteKey) throw new TaxError(409, "Transaction already has a different tax receipt");
        return { ...view(stored), reused: true };
      }
      const quote = await calculate(input);
      if (expected !== quote.fingerprint) throw new TaxError(409, "Expected tax result differs from the current quote");
      const changed = insert.run(id, quoteKey, JSON.stringify(quote), Date.now()).changes;
      const record = select.get(id);
      if (!changed && record.input_hash !== quoteKey) throw new TaxError(409, "Transaction already has a different tax receipt");
      return { ...view(record), reused: !changed };
    },
  };
}
