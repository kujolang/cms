import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { compileRates } from "../src/quotes.mjs";
import { openFulfillment } from "../src/fulfillment.mjs";
import rates from "../examples/rates.json" with { type: "json" };

test("specific zones, weight rounding, free thresholds and currency are deterministic", () => {
  const incomplete = structuredClone(rates);
  incomplete.zones[0].regions = Array(1);
  assert.throws(() => compileRates(incomplete), /shipping zone/u);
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

test("shipment queue separates states, pages deterministically and omits tracking", t => {
  const store = openFulfillment(":memory:");
  t.after(store.close);
  for (let index = 0; index < 51; index++) store.create(randomUUID(), "ground");
  const shipped = randomUUID();
  store.create(shipped, "ground");
  store.transition(shipped, "packed", 1);
  store.transition(shipped, "shipped", 2, "FIXTURE 10000");
  const first = store.queue("pending", 0);
  const second = store.queue("pending", first.next_offset);
  assert.equal(first.shipments.length, 50);
  assert.equal(second.shipments.length, 1);
  assert.equal(second.next_offset, null);
  assert.equal(new Set([...first.shipments, ...second.shipments].map(row => row.order_id)).size, 51);
  assert.equal(store.queue("shipped", 0).shipments[0].order_id, shipped);
  assert.equal(Object.hasOwn(store.queue("shipped", 0).shipments[0], "tracking"), false);
  assert.throws(() => store.queue("all", 0), { status: 400 });
});

test("operator queues support method, shift windows, priorities, page sizes and workload totals", t => {
  let time = 1000;
  const store = openFulfillment(":memory:", () => time);
  t.after(store.close);
  const [early, later, express] = [randomUUID(), randomUUID(), randomUUID()];
  store.create(early, "ground");
  time = 2000;
  store.create(later, "ground");
  time = 3000;
  store.create(express, "express");
  assert.deepEqual(store.queue("pending", 0, { method: "ground" }).shipments.map(row => row.order_id), [later, early]);
  assert.deepEqual(store.queue("pending", 0, { from: 1000, until: 2000 }).shipments.map(row => row.order_id), [early]);
  assert.equal(store.queue("pending", 0, { order: "oldest" }).shipments[0].order_id, early);
  const first = store.queue("pending", 0, { method: "ground", limit: 1, summary: true });
  assert.equal(first.total, 2);
  assert.equal(first.shipments.length, 1);
  assert.equal(first.next_offset, 1);
  assert.equal(store.queue("pending", first.next_offset, { method: "ground", limit: 1 }).shipments[0].order_id, early);
  assert.throws(() => store.queue("pending", 0, { from: 3, until: 2 }), { status: 400 });
});
