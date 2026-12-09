import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { compileRates } from "../src/quotes.mjs";
import { openFulfillment } from "../src/fulfillment.mjs";
import rates from "../examples/rates.json" with { type: "json" };

test("specific zones, weight rounding, free thresholds and currency are deterministic", () => {
  const quote = compileRates(rates);
  const destination = { country: "US", region: "MI", currency: "USD", grams: 1001, subtotal_minor: 4000 };
  assert.equal(quote(destination).methods[0].amount_minor, 550);
  assert.equal(quote({ ...destination, region: "OH" }).methods[0].amount_minor, 800);
  assert.equal(quote({ ...destination, subtotal_minor: 10000 }).methods[0].amount_minor, 0);
  assert.deepEqual(quote({ ...destination, grams: 30001 }).methods, []);
  assert.deepEqual(quote({ ...destination, currency: "CAD" }).methods, []);
  assert.throws(() => compileRates({ ...rates, zones: [...rates.zones, { ...rates.zones[0], key: "duplicate" }] }), /Ambiguous/u);
  assert.throws(() => quote({ ...destination, grams: 1.1 }), /Invalid shipment/u);
});

test("fulfillment is ordered, versioned and idempotent on admission", () => {
  const store = openFulfillment(":memory:");
  const id = randomUUID();
  try {
    assert.equal(store.create(id, "ground").state, "pending");
    assert.equal(store.create(id, "ground").version, 1);
    assert.throws(() => store.create(id, "express"), /different/u);
    assert.throws(() => store.transition(id, "delivered", 1), /Invalid/u);
    assert.equal(store.transition(id, "packed", 1).version, 2);
    assert.throws(() => store.transition(id, "shipped", 2), /Invalid/u);
    assert.equal(store.transition(id, "shipped", 2, "FIXTURE 10000").tracking, "FIXTURE 10000");
    assert.throws(() => store.transition(id, "delivered", 2), /Invalid/u);
    assert.equal(store.transition(id, "delivered", 3).state, "delivered");
  } finally { store.close(); }
});
