import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { compileTaxRates } from "../src/quotes.mjs";
import { openTaxRecords } from "../src/records.mjs";
import rates from "../examples/rates.json" with { type: "json" };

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

test("records are immutable and replay an accepted calculation after rates change", () => {
  const store = openTaxRecords(":memory:");
  const transaction = randomUUID();
  try {
    const accepted = quote(cart);
    assert.throws(() => store.commit(transaction, cart, "0".repeat(64), quote), /differs/u);
    assert.equal(store.commit(transaction, cart, accepted.fingerprint, quote).reused, false);
    const next = () => { throw new Error("Replays use stored evidence"); };
    assert.equal(store.commit(transaction, cart, accepted.fingerprint, next).reused, true);
    assert.throws(() => store.commit(transaction, { ...cart, region: "IL" }, accepted.fingerprint, next), /different/u);
    assert.deepEqual(store.get(transaction).calculation, accepted);
  } finally { store.close(); }
});
