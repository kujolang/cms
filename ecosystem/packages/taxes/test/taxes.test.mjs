import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { compileTaxRates } from "../src/quotes.mjs";
import { openTaxRecords } from "../src/records.mjs";
import { compileStripeTax } from "../src/stripe.mjs";
import { apiKey, clock, stripeFixture } from "../fixtures/stripe.mjs";
import rates from "../examples/rates.json" with { type: "json" };
import stripeConfiguration from "../examples/stripe-tax.json" with { type: "json" };

const quote = compileTaxRates(rates);
const item = { id: "line-a", tax_code: "standard", amount_minor: 101 };
const cart = { country: "US", region: "MI", currency: "USD", amounts: "exclusive", items: [item] };

test("configured regions and categories round minor units per line deterministically", () => {
  const exact = quote(cart);
  assert.deepEqual([exact.net_minor, exact.tax_minor, exact.gross_minor], [101, 6, 107]);
  assert.equal(quote({ ...cart, region: "WI" }).tax_minor, 3);
  assert.equal(quote({ ...cart, amounts: "inclusive", items: [{ ...item, amount_minor: 1060 }] }).tax_minor, 60);
  assert.equal(quote({ ...cart, items: [{ ...item, tax_code: "exempt" }] }).tax_minor, 0);
  assert.throws(() => quote({ ...cart, country: "CA" }), /No configured rate/u);
  assert.throws(() => quote({ ...cart, items: [{ ...item, tax_code: "unknown" }] }), /No rate/u);
});

test("Stripe sandbox verifies each line, shipping, price behavior and exact totals", async () => {
  const fixture = stripeFixture();
  const opts = { configuration: stripeConfiguration, apiKey, fetchImpl: fixture.fetchImpl, now: () => clock * 1000 };
  assert.throws(() => compileStripeTax({ ...opts, apiKey: "sk_live_fixture_will_not_run" }), /sandbox Tax API key/u);
  const calculate = compileStripeTax(opts);
  const order = { country: "CA", region: "BC", currency: "CAD", amounts: "exclusive",
    items: [{ ...item, amount_minor: 1000 }, { id: "line-b", tax_code: "standard", amount_minor: 100 },
      { id: "shipping", tax_code: "shipping", amount_minor: 125 }] };
  const first = await calculate(order);
  const second = await calculate({ ...order, items: [...order.items].reverse() });
  assert.equal(first.fingerprint, second.fingerprint);
  assert.notEqual(first.calculation_id, second.calculation_id);
  assert.deepEqual([first.net_minor, first.tax_minor, first.gross_minor], [1225, 147, 1372]);
  const inclusive = await calculate({ ...order, amounts: "inclusive" });
  assert.deepEqual([inclusive.net_minor, inclusive.tax_minor, inclusive.gross_minor], [1094, 131, 1225]);
  for (const wrong of [{ region: "ON" }, { country: "US", region: "MI" }, { currency: "USD" }]) {
    await assert.rejects(calculate({ ...order, ...wrong }), { status: 422 });
  }
  await assert.rejects(calculate({ ...order, items: [{ ...item, tax_code: "unmapped" }] }), { status: 422 });
  assert.equal(fixture.calls.length, 3);
  for (const change of [
    result => ({ ...result, livemode: true }),
    result => ({ ...result, amount_total: result.amount_total + 1 }),
    result => ({ ...result, currency: "usd" }),
    result => ({ ...result, expires_at: clock }),
    result => ({ ...result, shipping_cost: { ...result.shipping_cost, tax_behavior: "inclusive" } }),
    result => ({ ...result, line_items: { ...result.line_items, data: [result.line_items.data[0], result.line_items.data[0]] } }),
  ]) {
    fixture.transform(change);
    await assert.rejects(calculate(order), { status: 502 });
  }
  fixture.transform(() => new Response("Do not forward provider diagnostics", { status: 400 }));
  await assert.rejects(calculate(order), { status: 422, message: "Stripe Tax could not calculate this destination" });
});

test("records are immutable and replay an accepted calculation after rates change", async () => {
  const store = openTaxRecords(":memory:");
  const transaction = randomUUID();
  try {
    const accepted = quote(cart);
    await assert.rejects(store.commit(transaction, cart, "0".repeat(64), quote), /differs/u);
    assert.equal((await store.commit(transaction, cart, accepted.fingerprint, quote)).reused, false);
    const next = () => { throw new Error("Replays use stored evidence"); };
    assert.equal((await store.commit(transaction, cart, accepted.fingerprint, next)).reused, true);
    await assert.rejects(store.commit(transaction, { ...cart, region: "IL" }, accepted.fingerprint, next), /different/u);
    assert.deepEqual(store.get(transaction).calculation, accepted);
  } finally { store.close(); }
});

test("receipt history pages accepted monetary totals without item or provider details", async t => {
  const store = openTaxRecords(":memory:");
  t.after(store.close);
  const accepted = quote(cart);
  for (let index = 0; index < 51; index++) await store.commit(randomUUID(), cart, accepted.fingerprint, quote);
  const first = store.history(0);
  const last = store.history(first.next_offset);
  assert.equal(first.items.length, 50);
  assert.equal(last.items.length, 1);
  assert.equal(last.next_offset, null);
  assert.equal(new Set([...first.items, ...last.items].map(row => row.transaction_id)).size, 51);
  assert.deepEqual(Object.keys(first.items[0]), ["transaction_id", "created_at", "currency", "net_minor", "tax_minor", "gross_minor", "fingerprint"]);
  assert.equal(first.items[0].gross_minor, 107);
  assert.throws(() => store.history(-1), { status: 400 });
});

test("tax reconciliation filters currency, provider and time, and separates monetary totals", async t => {
  let time = 1000;
  const store = openTaxRecords(":memory:", () => time);
  t.after(store.close);
  const [usd, cad, legacy] = [randomUUID(), randomUUID(), randomUUID()];
  const accepted = quote(cart);
  await store.commit(usd, cart, accepted.fingerprint, quote);
  time = 2000;
  await store.commit(cad, cart, accepted.fingerprint, () => ({ ...accepted, currency: "CAD", provider: "stripe_tax_sandbox" }));
  time = 3000;
  const { provider, ...oldReceipt } = accepted;
  await store.commit(legacy, cart, accepted.fingerprint, () => oldReceipt);
  assert.deepEqual(store.history(0, { currency: "CAD" }).items.map(row => row.transaction_id), [cad]);
  assert.deepEqual(store.history(0, { provider: "configured_rates" }).items.map(row => row.transaction_id), [legacy, usd]);
  assert.deepEqual(store.history(0, { from: 2000, until: 3000 }).items.map(row => row.transaction_id), [cad]);
  const first = store.history(0, { limit: 1, summary: true });
  assert.equal(first.items.length, 1);
  assert.equal(first.next_offset, 1);
  assert.deepEqual(first.totals.map(row => [row.currency, row.records, row.tax_minor]), [["CAD", 1, 6], ["USD", 2, 12]]);
  assert.throws(() => store.history(0, { provider: "unknown" }), { status: 400 });
});

test("tax summary returns all 300 currency groups and signals an exceeded bound", async t => {
  const store = openTaxRecords(":memory:");
  t.after(store.close);
  const accepted = quote(cart);
  for (let index = 0; index <= 300; index += 1) {
    const currency = "A" + String.fromCharCode(65 + Math.floor(index / 26), 65 + index % 26);
    await store.commit(randomUUID(), cart, accepted.fingerprint, () => ({ ...accepted, currency }));
    if (index === 299) assert.equal(store.history(0, { limit: 1, summary: true }).totals.length, 300);
  }
  assert.throws(() => store.history(0, { limit: 1, summary: true }), { status: 409 });
  assert.equal(store.history(0, { currency: "AAA", summary: true }).totals.length, 1);
});

test("tax history distinguishes the offset ceiling from an exhausted result", async t => {
  const store = openTaxRecords(":memory:");
  t.after(() => store.close());
  const quote = { fingerprint: "same-reviewed-quote", currency: "USD", net_minor: 100, tax_minor: 5, gross_minor: 105 };
  for (let index = 0; index < 50_002; index++) await store.commit(String(index), { index }, quote.fingerprint, () => quote);
  const before = store.history(49_999, { limit: 1 });
  assert.equal(before.next_offset, 50_000);
  assert.equal(before.truncated, undefined);
  const stopped = store.history(50_000, { limit: 1 });
  assert.equal(stopped.next_offset, null);
  assert.equal(stopped.truncated, true);
  assert.equal(store.history(50_000, { limit: 2 }).truncated, undefined);
});
