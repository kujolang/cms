import assert from "node:assert/strict";
import test from "node:test";
import { openDiscounts } from "../src/discounts.mjs";

const owner = { id: 1, permissions: ["discounts.manage"] };
const current = Date.UTC(2026, 11, 9);
const iso = (value) => new Date(value).toISOString();
const base = { code: "HARBOR15", mode: "percentage", basis_points: 1500, currencies: ["USD", "CAD"],
  eligible_skus: ["shirt"], minimum_by_currency: { USD: 3000, CAD: 1000 }, active: true, usage_limit: 1,
  starts_at: iso(current - 1000), ends_at: iso(current + 1000), expected_version: 0 };
const order = { order_id: "fixture-order-1", code: "harbor15", currency: "USD", lines: [
  { sku: "shirt", quantity: 2, unit_minor: 1001 }, { sku: "patch", quantity: 1, unit_minor: 1000 },
] };

function fixture(t, terms = base) {
  let time = current;
  const store = openDiscounts({ path: ":memory:", now: () => time });
  t.after(() => store.close());
  store.setCoupon(owner, terms);
  return { store, setTime(value) { time = value; } };
}

test("percentage uses exact eligible minor units, subtotal minimum and explicit currency", (t) => {
  const { store } = fixture(t);
  assert.deepEqual(store.preview(order), { code: "HARBOR15", currency: "USD", subtotal_minor: 3002,
    eligible_minor: 2002, discount_minor: 300, total_minor: 2702, coupon_version: 1, remaining_uses: 1 });
  assert.throws(() => store.preview({ ...order, currency: "EUR" }), { status: 409 });
  assert.throws(() => store.preview({ ...order, lines: [order.lines[0]] }), { status: 409 });
  assert.throws(() => store.preview({ ...order, lines: [{ sku: "patch", quantity: 5, unit_minor: 1000 }] }), { status: 409 });
  assert.throws(() => store.preview({ ...order, lines: [{ sku: "shirt", quantity: 2, unit_minor: Number.MAX_SAFE_INTEGER }] }), { status: 400 });
});

test("fixed discount caps at eligible subtotal and active periods exclude their end", (t) => {
  const { store, setTime } = fixture(t, { ...base, mode: "fixed", basis_points: undefined,
    fixed_minor: 9999, currencies: ["USD"], minimum_by_currency: {} });
  const quote = store.preview(order);
  assert.equal(quote.discount_minor, 2002);
  assert.equal(quote.total_minor, 1000);
  setTime(current + 1000);
  assert.throws(() => store.preview(order), { status: 409 });
  assert.throws(() => store.setCoupon({ id: 8, permissions: [] }, { ...base, expected_version: 1 }), { status: 403 });
});

test("one order consumes quota once; replay remains consistent after expiry", (t) => {
  const { store, setTime } = fixture(t);
  assert.equal(store.preview(order).remaining_uses, 1);
  const initial = store.redeem({ ...order, expected_coupon_version: 1 });
  assert.equal(initial.remaining_uses, 0);
  assert.throws(() => store.redeem({ ...order, order_id: "fixture-order-2" }), { status: 409 });
  setTime(current + 3000);
  assert.deepEqual({ ...store.receipt(owner, order.order_id), reused: false }, initial);
  const report = store.redemptionReport(owner, { code: base.code, currency: "USD", minimum: initial.discount_minor,
    from: initial.redeemed_at, before: initial.redeemed_at + 1 });
  assert.deepEqual(report.items.map(row => [row.order_id, row.discount_minor]), [[order.order_id, initial.discount_minor]]);
  for (const filter of [{ code: "unrelated" }, { currency: "CAD" }, { minimum: initial.discount_minor + 1 },
    { from: initial.redeemed_at + 1 }, { before: initial.redeemed_at }]) assert.deepEqual(store.redemptionReport(owner, filter).items, []);
  assert.equal(report.next_offset, null);
  assert.throws(() => store.redemptionReport({ id: 2, permissions: [] }), { status: 403 });
  assert.throws(() => store.receipt({ id: 2, permissions: [] }, order.order_id), { status: 403 });
  assert.throws(() => store.receipt(owner, "unknown-order"), { status: 404 });
  assert.deepEqual(store.redeem({ ...order, lines: [...order.lines].reverse() }), { ...initial, reused: true });
  assert.throws(() => store.redeem({ ...order, lines: [{ sku: "shirt", quantity: 3, unit_minor: 1001 }] }), { status: 409 });
  assert.equal(store.stats().redemptions, 1);
});

test("coupon version prevents an altered quote from being redeemed", (t) => {
  const { store } = fixture(t);
  store.setCoupon(owner, { ...base, expected_version: 1, basis_points: 2500 });
  assert.throws(() => store.redeem({ ...order, expected_coupon_version: 1 }), { status: 409 });
  assert.equal(store.redeem({ ...order, expected_coupon_version: 2 }).discount_minor, 500);
  assert.throws(() => store.redeem({ ...order, expected_coupon_version: 1 }), { status: 409 });
});
