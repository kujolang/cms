import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class AffiliateError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const code = /^[a-z][a-z0-9_-]{1,39}$/u;
export const order = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export const affiliateLabel = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const path = /^\/(?:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)?$/u;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const reportLimit = 200;
const reportOffsetLimit = 999_999;

export function compilePrograms(config) {
  if (!config || config.schema !== "kujo.cms.affiliate-programs/v1" || Object.keys(config).length !== 3 ||
      !integer(config.revision, 1, 1_000_000) || !Array.isArray(config.programs) ||
      !integer(config.programs.length, 1, 200)) throw new Error("Invalid affiliate program table");
  const entries = new Map();
  for (const input of config.programs) {
    if (!input || Object.keys(input).length !== 6 || typeof input.code !== "string" || !code.test(input.code) ||
        entries.has(input.code) || typeof input.affiliate !== "string" || !affiliateLabel.test(input.affiliate) ||
        typeof input.destination !== "string" || !path.test(input.destination) || input.destination.length > 180 ||
        !integer(input.basis_points, 1, 10000) || typeof input.currency !== "string" || !/^[A-Z]{3}$/u.test(input.currency) ||
        !integer(input.ttl_seconds, 60, 30 * 86400)) throw new Error("Invalid affiliate program");
    entries.set(input.code, { ...input, revision: config.revision });
  }
  return entries;
}

export function signer(secret, now = Date.now) {
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(secret ?? "")) throw new Error("Configure a private affiliate signing key");
  const sign = value => createHmac("sha256", secret).update(value).digest();
  return {
    issue(program) {
      const issued = now();
      const payload = Buffer.from(JSON.stringify([program.code, program.revision, issued, randomBytes(16).toString("hex")])).toString("base64url");
      return payload + "." + sign(payload).toString("base64url");
    },
    open(token) {
      if (typeof token !== "string" || !/^[A-Za-z0-9_-]{12,250}\.[A-Za-z0-9_-]{43}$/u.test(token)) {
        throw new AffiliateError(400, "Invalid referral token");
      }
      const [payload, signature] = token.split(".");
      if (!timingSafeEqual(sign(payload), Buffer.from(signature, "base64url"))) throw new AffiliateError(401, "Referral token could not be verified");
      const [name, revision, issued, nonce] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (!code.test(name) || !integer(revision, 1, 1_000_000) || !integer(issued, 1, now()) || !/^[a-f0-9]{32}$/u.test(nonce)) {
        throw new AffiliateError(400, "Invalid referral issuance");
      }
      return { name, revision, issued, ref_hash: createHash("sha256").update(token).digest("hex") };
    },
  };
}
export function commission(program, receipt, attribution, now = Date.now) {
  const { order_id, status, currency, placed, eligible_minor } = receipt;
  if (status !== "paid" || typeof order_id !== "string" || !order.test(order_id) || currency !== program.currency ||
      !integer(eligible_minor, 1, 1_000_000_000) || !integer(placed, attribution.issued, now()) ||
      placed > attribution.issued + program.ttl_seconds * 1000 ||
      now() > attribution.issued + (program.ttl_seconds + 3 * 86400) * 1000) {
    throw new AffiliateError(409, "No verified paid conversion within this referral window");
  }
  const amount = Number(BigInt(eligible_minor) * BigInt(program.basis_points) / 10000n);
  return { order_id, currency, affiliate: program.affiliate, program: program.code, revision: program.revision,
    eligible_minor, basis_points: program.basis_points, commission_minor: amount };
}

export function openLedger(file) {
  if (file !== ":memory:") {
    mkdirSync(dirname(resolve(file)), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(file, "ax", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const detail = lstatSync(file);
    if (!detail.isFile() || detail.uid !== process.getuid() || (detail.mode & 0o077)) throw new Error("Affiliate ledger requires an owned private file");
  }
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS conversions(
    order_id TEXT PRIMARY KEY, reference_hash TEXT NOT NULL, affiliate TEXT NOT NULL, currency TEXT NOT NULL,
    commission_minor INTEGER NOT NULL, record TEXT NOT NULL, recorded_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS affiliate_amounts ON conversions(affiliate,currency,recorded_at);
  CREATE TABLE IF NOT EXISTS settlement_checks(
    order_id TEXT PRIMARY KEY REFERENCES conversions(order_id), refunded_minor INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('clear','partial_refund','full_refund')), checked_at INTEGER NOT NULL
  ) WITHOUT ROWID;`);
  const find = db.prepare("SELECT reference_hash,record FROM conversions WHERE order_id=?");
  const add = db.prepare("INSERT OR IGNORE INTO conversions VALUES(?,?,?,?,?,?,?)");
  const paymentCheck = db.prepare(`INSERT INTO settlement_checks VALUES(?,?,?,?)
    ON CONFLICT(order_id) DO UPDATE SET refunded_minor=excluded.refunded_minor,state=excluded.state,checked_at=excluded.checked_at
    WHERE excluded.refunded_minor>=settlement_checks.refunded_minor AND excluded.checked_at>=settlement_checks.checked_at`);
  const currentCheck = db.prepare("SELECT order_id,state,refunded_minor,checked_at FROM settlement_checks WHERE order_id=?");
  const matching = `FROM conversions c LEFT JOIN settlement_checks checks ON c.order_id=checks.order_id
    WHERE c.recorded_at>=? AND c.recorded_at<? AND (? IS NULL OR c.affiliate=?) AND (? IS NULL OR c.currency=?)
    AND (? IS NULL OR COALESCE(checks.state,'unchecked')=?) AND (? IS NULL OR checks.checked_at<?)`;
  const report = db.prepare(`SELECT c.affiliate,c.currency,COUNT(*) AS conversions,SUM(c.commission_minor) AS commission_minor,
    SUM(CASE WHEN checks.state='clear' THEN c.commission_minor ELSE 0 END) AS checked_commission_minor,
    SUM(CASE WHEN checks.state='full_refund' THEN c.commission_minor ELSE 0 END) AS reversed_commission_minor,
    SUM(CASE WHEN checks.state='partial_refund' THEN 1 ELSE 0 END) AS partial_refunds,
    SUM(CASE WHEN checks.state IS NULL THEN 1 ELSE 0 END) AS unchecked_conversions,
    MIN(checks.checked_at) AS oldest_check_at
    ${matching} GROUP BY c.affiliate,c.currency ORDER BY c.affiliate,c.currency LIMIT ? OFFSET ?`);
  const currencyTotals = db.prepare(`SELECT c.currency,COUNT(*) AS conversions,SUM(c.commission_minor) AS commission_minor,
    SUM(CASE WHEN checks.state='clear' THEN c.commission_minor ELSE 0 END) AS checked_commission_minor
    ${matching} GROUP BY c.currency ORDER BY c.currency LIMIT 301`);
  function known(id, hash) {
    const row = find.get(id);
    if (!row) return null;
    if (row.reference_hash !== hash) throw new AffiliateError(409, "Order has a different referral receipt");
    return { ...JSON.parse(row.record), reused: true };
  }
  return {
    close: () => db.close(), existing: known,
    conversion(id) {
      const row = find.get(id);
      if (!row) throw new AffiliateError(404, "Conversion was not found");
      return JSON.parse(row.record);
    },
    checkSettlement(conversion, paid, at) {
      const { refunded_minor: refunded, total_minor: total } = paid;
      if (paid.order_id !== conversion.order_id || paid.status !== "paid" || paid.currency !== conversion.currency ||
          paid.eligible_minor !== conversion.eligible_minor || !integer(total, 1, Number.MAX_SAFE_INTEGER) || !integer(refunded, 0, total)) {
        throw new AffiliateError(409, "Commerce could not verify the conversion's current settlement");
      }
      const state = refunded === total ? "full_refund" : refunded > 0 ? "partial_refund" : "clear";
      paymentCheck.run(conversion.order_id, refunded, state, at);
      return currentCheck.get(conversion.order_id);
    },
    record(receipt, hash, at) {
      const row = add.run(receipt.order_id, hash, receipt.affiliate, receipt.currency, receipt.commission_minor, JSON.stringify(receipt), at);
      return row.changes ? { ...receipt, reused: false } : known(receipt.order_id, hash);
    },
    report(from, until, offset = 0, affiliate = null,
      { currency = null, settlement = null, checkedBefore = null, limit = reportLimit, summary = false } = {}) {
      if (!integer(offset, 0, reportOffsetLimit) || (affiliate !== null && !affiliateLabel.test(affiliate)) ||
          (currency !== null && !/^[A-Z]{3}$/u.test(currency)) ||
          (settlement !== null && !["clear", "full_refund", "partial_refund", "unchecked"].includes(settlement)) ||
          (checkedBefore !== null && !integer(checkedBefore, 0, Number.MAX_SAFE_INTEGER)) ||
          !integer(limit, 1, reportLimit) || typeof summary !== "boolean") throw new AffiliateError(400, "Invalid affiliate filter");
      const filters = [from, until, affiliate, affiliate, currency, currency, settlement, settlement, checkedBefore, checkedBefore];
      const rows = report.all(...filters, limit + 1, offset);
      const truncated = rows.length > limit;
      const currencies = summary ? currencyTotals.all(...filters) : null;
      if (currencies?.length > 300) throw new AffiliateError(409, "Narrow the payout summary to fewer currencies");
      const nextOffset = truncated && offset + limit <= reportOffsetLimit ? offset + limit : null;
      return { totals: rows.slice(0, limit), truncated, next_offset: nextOffset,
        ...(currencies && { currencies }) };
    },
  };
}
