import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TaxError, hash } from "./quotes.mjs";

export function openTaxRecords(path, now = Date.now) {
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
  db.exec("CREATE INDEX IF NOT EXISTS tax_records_recent ON tax_records(created_at DESC,id)");
  const matching = `FROM tax_records WHERE (? IS NULL OR json_extract(snapshot,'$.currency')=?)
    AND (? IS NULL OR COALESCE(json_extract(snapshot,'$.provider'),'configured_rates')=?)
    AND (? IS NULL OR created_at>=?) AND (? IS NULL OR created_at<?)`;
  const history = db.prepare("SELECT id,created_at,snapshot " + matching + " ORDER BY created_at DESC,id LIMIT ? OFFSET ?");
  const totals = db.prepare(`SELECT json_extract(snapshot,'$.currency') AS currency,COUNT(*) AS records,
    SUM(json_extract(snapshot,'$.tax_minor')) AS tax_minor ${matching} GROUP BY 1 ORDER BY 1 LIMIT 301`);
  const insert = db.prepare("INSERT OR IGNORE INTO tax_records VALUES(?,?,?,?)");
  const select = db.prepare("SELECT * FROM tax_records WHERE id=?");
  function view(row) {
    return { transaction_id: row.id, created_at: row.created_at, calculation: JSON.parse(row.snapshot) };
  }
  return {
    close: () => db.close(),
    history(offset, { currency = null, provider = null, from = null, until = null, limit = 50, summary = false } = {}) {
      const timestamp = value => value === null || (Number.isSafeInteger(value) && value >= 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 50_000 ||
          (currency !== null && (typeof currency !== "string" || !/^[A-Z]{3}$/u.test(currency))) ||
          (provider !== null && !["configured_rates", "stripe_tax_sandbox"].includes(provider)) ||
          !timestamp(from) || !timestamp(until) || (from !== null && until !== null && from >= until) ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 50 || typeof summary !== "boolean") {
        throw new TaxError(400, "Invalid tax history filter");
      }
      const filters = [currency, currency, provider, provider, from, from, until, until];
      const records = history.all(...filters, limit + 1, offset);
      const byCurrency = summary ? totals.all(...filters) : null;
      if (byCurrency?.length > 300) throw new TaxError(409, "Narrow the tax summary to fewer currencies");
      return { items: records.slice(0, limit).map(row => {
        const { currency, net_minor, tax_minor, gross_minor, fingerprint } = JSON.parse(row.snapshot);
        return { transaction_id: row.id, created_at: row.created_at, currency, net_minor, tax_minor, gross_minor, fingerprint };
      }), next_offset: records.length > limit && offset + limit <= 50_000 ? offset + limit : null,
        ...(records.length > limit && offset + limit > 50_000 && { truncated: true }),
        ...(byCurrency && { totals: byCurrency }) };
    },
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
      const changed = insert.run(id, quoteKey, JSON.stringify(quote), now()).changes;
      const record = select.get(id);
      if (!changed && record.input_hash !== quoteKey) throw new TaxError(409, "Transaction already has a different tax receipt");
      return { ...view(record), reused: !changed };
    },
  };
}
