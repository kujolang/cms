import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class DiscountError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (condition, status, message) => { if (!condition) throw new DiscountError(status, message); };
const currencyCode = /^[A-Z]{3}$/u;
const productKey = /^[a-z0-9][a-z0-9_.:-]{0,95}$/iu;
const orderKey = /^[a-z0-9][a-z0-9_.:-]{0,127}$/iu;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const maxMinor = BigInt(Number.MAX_SAFE_INTEGER);
const amount = (value) => Number.isSafeInteger(value) && value >= 0;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const permits = (actor, permission) => actor.permissions?.some((item) => item === "*" || item === permission ||
  (typeof item === "string" && item.endsWith(".*") && permission.startsWith(item.slice(0, -1))));

function couponCode(value) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  check(/^[A-Z0-9][A-Z0-9_-]{1,31}$/u.test(code), 400, "Invalid coupon code.");
  return code;
}

function instant(value) {
  if (value === null || value === undefined) return null;
  check(typeof value === "string" && timestamp.test(value), 400, "Use ISO-8601 times with explicit time zones.");
  const time = Date.parse(value);
  const day = new Date(value.slice(0, 10) + "T00:00:00.000Z");
  check(Number.isFinite(time) && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value.slice(0, 10),
    400, "Invalid effective instant.");
  return time;
}

function validateCoupon(raw) {
  const code = couponCode(raw.code);
  check(Array.isArray(raw.currencies) && raw.currencies.length >= 1 && raw.currencies.length <= 25 &&
    Array.from(raw.currencies).every((value) => typeof value === "string" && currencyCode.test(value)) &&
    new Set(raw.currencies).size === raw.currencies.length, 400, "Provide distinct uppercase currency codes.");
  const currencies = [...raw.currencies].sort();
  const skuInput = raw.eligible_skus ?? [];
  check(Array.isArray(skuInput) && skuInput.length <= 100 && Array.from(skuInput).every((sku) => typeof sku === "string" && productKey.test(sku)) &&
    new Set(skuInput).size === skuInput.length, 400, "Provide distinct eligible SKUs.");
  const eligible_skus = [...skuInput].sort();
  const mins = raw.minimum_by_currency ?? {};
  check(mins && typeof mins === "object" && !Array.isArray(mins) &&
    Object.entries(mins).every(([currency, minimum]) => currencies.includes(currency) && amount(minimum)),
  400, "Provide minimums as nonnegative minor units for the configured currencies.");
  const minimum_by_currency = Object.fromEntries(Object.entries(mins).sort(([left], [right]) => left.localeCompare(right)));
  const starts_at = instant(raw.starts_at);
  const ends_at = instant(raw.ends_at);
  check(starts_at === null || ends_at === null || ends_at > starts_at, 400, "The effective period is empty.");
  const usage_limit = raw.usage_limit ?? null;
  check((usage_limit === null || positive(usage_limit)) && typeof raw.active === "boolean", 400, "Invalid usage or activation settings.");
  const terms = { code, currencies, eligible_skus, minimum_by_currency, starts_at, ends_at, usage_limit, active: raw.active };
  if (raw.mode === "fixed") {
    check(currencies.length === 1 && positive(raw.fixed_minor) && raw.basis_points === undefined, 400,
      "Fixed discounts require one currency and a positive minor amount.");
    return { ...terms, mode: "fixed", fixed_minor: raw.fixed_minor };
  }
  check(raw.mode === "percentage" && Number.isInteger(raw.basis_points) && raw.basis_points >= 1 && raw.basis_points <= 10_000 &&
    raw.fixed_minor === undefined, 400, "Percentage discounts require 1 to 10,000 basis points.");
  return { ...terms, mode: "percentage", basis_points: raw.basis_points };
}

function prepareOrder(input, redeem) {
  if (redeem && input.expected_coupon_version !== undefined) {
    check(positive(input.expected_coupon_version), 400, "Invalid expected coupon version.");
  }
  const code = couponCode(input.code);
  check(typeof input.currency === "string" && currencyCode.test(input.currency), 400, "Use an uppercase currency code.");
  check(Array.isArray(input.lines) && input.lines.length > 0 && input.lines.length <= 100, 400, "Provide 1 to 100 order lines.");
  if (redeem || input.order_id !== undefined) {
    check(typeof input.order_id === "string" && orderKey.test(input.order_id), 400, "Provide a stable order ID.");
  }
  const grouped = new Map();
  let subtotal = 0n;
  for (const item of input.lines) {
    check(item && typeof item === "object" && Object.keys(item).length === 3 && typeof item.sku === "string" &&
      productKey.test(item.sku) && positive(item.quantity) && item.quantity <= 1_000_000 && amount(item.unit_minor),
    400, "Invalid order line or minor-unit amount.");
    const key = JSON.stringify([item.sku, item.unit_minor]);
    const found = grouped.get(key);
    if (found) found.quantity += item.quantity;
    else grouped.set(key, { sku: item.sku, unit_minor: item.unit_minor, quantity: item.quantity });
    subtotal += BigInt(item.quantity) * BigInt(item.unit_minor);
    check(subtotal <= maxMinor, 400, "Order total exceeds safe minor units.");
  }
  const lines = [...grouped.values()].sort((left, right) => left.sku < right.sku ? -1 : left.sku > right.sku ? 1 : left.unit_minor - right.unit_minor);
  return { order_id: input.order_id, code, currency: input.currency, lines, subtotal };
}

function quote(terms, order, now, redeemed) {
  check(terms.active && (terms.starts_at === null || terms.starts_at <= now) &&
    (terms.ends_at === null || terms.ends_at > now), 409, "Coupon is outside its active period.");
  check(terms.currencies.includes(order.currency), 409, "Coupon does not apply to this currency.");
  check(order.subtotal >= BigInt(terms.minimum_by_currency[order.currency] ?? 0), 409, "Order does not meet the coupon minimum.");
  check(terms.usage_limit === null || redeemed < terms.usage_limit, 409, "Coupon usage limit was reached.");
  const eligible = new Set(terms.eligible_skus);
  const base = order.lines.reduce((value, line) => !eligible.size || eligible.has(line.sku)
    ? value + BigInt(line.quantity) * BigInt(line.unit_minor) : value, 0n);
  const calculated = terms.mode === "fixed" ? BigInt(terms.fixed_minor) : (base * BigInt(terms.basis_points)) / 10_000n;
  const discount = calculated > base ? base : calculated;
  check(discount > 0n, 409, "Coupon produces no discount on the eligible items.");
  return { code: order.code, currency: order.currency, subtotal_minor: Number(order.subtotal),
    eligible_minor: Number(base), discount_minor: Number(discount), total_minor: Number(order.subtotal - discount),
    coupon_version: terms.version };
}

function privatePath(path) {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error("Discounts needs a private mode-0600 database file.");
}

export function openDiscounts({ path, now = Date.now }) {
  privatePath(path);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS coupons (
      code TEXT PRIMARY KEY, definition TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS redemptions (
      order_id TEXT PRIMARY KEY, code TEXT NOT NULL REFERENCES coupons(code), fingerprint TEXT NOT NULL, receipt TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS redemption_count ON redemptions(code);
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, actor INTEGER NOT NULL, action TEXT NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL
    ) STRICT;
  `);
  const coupon = db.prepare("SELECT * FROM coupons WHERE code=?");
  const usage = db.prepare("SELECT count(*) AS n FROM redemptions WHERE code=?");
  const orderRecord = db.prepare("SELECT * FROM redemptions WHERE order_id=?");
  const redemptionReport = db.prepare(`WITH projected AS (
    SELECT order_id,code,json_extract(receipt,'$.currency') AS currency,
      json_extract(receipt,'$.discount_minor') AS discount_minor,
      json_extract(receipt,'$.coupon_version') AS coupon_version,
      json_extract(receipt,'$.redeemed_at') AS redeemed_at FROM redemptions)
    SELECT * FROM projected WHERE (? IS NULL OR code=?) AND (? IS NULL OR currency=?)
      AND (? IS NULL OR discount_minor>=?) AND (? IS NULL OR redeemed_at>=?) AND (? IS NULL OR redeemed_at<?)
    ORDER BY redeemed_at DESC,order_id LIMIT 26 OFFSET ?`);
  const rowTerms = (row) => ({ ...JSON.parse(row.definition), version: row.version, updated_at: row.updated_at });
  function manage(actor) { check(permits(actor, "discounts.manage"), 403, "Discount manager permission is required."); }
  function tx(operation, write = true) {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function snapshot(code) {
    const row = coupon.get(code);
    check(row, 404, "Coupon was not found.");
    return rowTerms(row);
  }

  return {
    setCoupon(actor, input) {
      manage(actor);
      const definition = validateCoupon(input);
      return tx(() => {
        const current = coupon.get(definition.code);
        check((current?.version ?? 0) === input.expected_version, 409, "Coupon configuration changed.");
        check(current || db.prepare("SELECT count(*) AS n FROM coupons").get().n < 10_000, 409, "Coupon capacity was reached.");
        check(definition.usage_limit === null || definition.usage_limit >= usage.get(definition.code).n, 409,
          "The usage limit cannot be lower than committed redemptions.");
        const row = db.prepare(`INSERT INTO coupons VALUES(?,?,1,?) ON CONFLICT(code) DO UPDATE SET
          definition=excluded.definition,version=coupons.version+1,updated_at=excluded.updated_at RETURNING *`)
          .get(definition.code, JSON.stringify(definition), now());
        db.prepare("INSERT INTO audit(actor,action,code,at) VALUES(?,?,?,?)").run(actor.id,
          current ? "coupon.updated" : "coupon.created", definition.code, now());
        return rowTerms(row);
      });
    },
    list(actor, offset = 0) {
      manage(actor);
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 10_000, 400, "Invalid offset.");
      return db.prepare("SELECT * FROM coupons ORDER BY code LIMIT 100 OFFSET ?").all(offset).map(rowTerms);
    },
    redemptionReport(actor, { code = null, currency = null, minimum = null, from = null, before = null, offset = 0 } = {}) {
      manage(actor);
      check((currency === null || typeof currency === "string" && currencyCode.test(currency)) &&
        (minimum === null || amount(minimum)) && (from === null || amount(from)) && (before === null || amount(before)) &&
        (from === null || before === null || from < before) && amount(offset), 400, "Invalid redemption report filters.");
      const normalized = code === null ? null : couponCode(code);
      const rows = redemptionReport.all(normalized, normalized, currency, currency, minimum, minimum, from, from, before, before, offset);
      return { items: rows.slice(0, 25), next_offset: rows.length === 26 ? offset + 25 : null };
    },
    receipt(actor, orderId) {
      manage(actor);
      check(typeof orderId === "string" && orderKey.test(orderId), 400, "Provide a stable order ID.");
      const row = orderRecord.get(orderId);
      check(row, 404, "Redemption receipt was not found.");
      return JSON.parse(row.receipt);
    },
    preview(input) {
      const order = prepareOrder(input, false);
      return tx(() => {
        const terms = snapshot(order.code);
        const used = usage.get(order.code).n;
        return { ...quote(terms, order, now(), used), remaining_uses: terms.usage_limit === null ? null : terms.usage_limit - used };
      }, false);
    },
    redeem(input) {
      const order = prepareOrder(input, true);
      const fingerprint = createHash("sha256").update(JSON.stringify([order.code, order.currency, order.lines])).digest("hex");
      return tx(() => {
        const known = orderRecord.get(order.order_id);
        if (known) {
          check(known.fingerprint === fingerprint, 409, "This order already has a different redemption receipt.");
          const receipt = JSON.parse(known.receipt);
          check(input.expected_coupon_version === undefined || input.expected_coupon_version === receipt.coupon_version, 409,
            "Redemption receipt has a different coupon version.");
          return { ...receipt, reused: true };
        }
        const terms = snapshot(order.code);
        check(input.expected_coupon_version === undefined || input.expected_coupon_version === terms.version, 409, "Coupon changed since preview.");
        const used = usage.get(order.code).n;
        const at = now();
        const receipt = { ...quote(terms, order, at, used), id: randomUUID(), order_id: order.order_id, redeemed_at: at,
          remaining_uses: terms.usage_limit === null ? null : terms.usage_limit - used - 1 };
        db.prepare("INSERT INTO redemptions VALUES(?,?,?,?)").run(order.order_id, order.code, fingerprint, JSON.stringify(receipt));
        return { ...receipt, reused: false };
      });
    },
    stats() {
      return { coupons: db.prepare("SELECT count(*) AS n FROM coupons").get().n,
        redemptions: db.prepare("SELECT count(*) AS n FROM redemptions").get().n };
    },
    close() { db.close(); },
  };
}
