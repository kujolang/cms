import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openEvents, publicEvent } from "../src/events.mjs";

const fixture = JSON.parse(await readFile(new URL("../examples/event.json", import.meta.url), "utf8"));
const raw = (meta = fixture.meta) => ({ ...fixture, id: 24, status: "published", meta_json: JSON.stringify(meta) });
const yearStart = Date.UTC(2027, 0, 1);
const user = { id: 1, permissions: [] };
const other = { id: 2, permissions: [] };
const administrator = { id: 3, permissions: ["events.manage"] };

test("projects only published event data and validates schedules and ticket links", () => {
  const record = publicEvent(raw({ ...fixture.meta, private_notes: "invisible" }));
  assert.equal(record.starts_at, "2027-03-21T17:00:00.000Z");
  assert.equal(record.speakers[0].name, "Mara Ellison");
  assert.equal(record.agenda[0].speaker, "mara");
  assert.equal(Object.hasOwn(record, "meta_json"), false);
  assert.equal(Object.hasOwn(record, "body"), false);
  assert.throws(() => publicEvent({ ...raw(), status: "draft" }), { status: 404 });
  assert.throws(() => publicEvent(raw({ event: { ...fixture.meta.event, ticket_url: "javascript:alert(1)" } })), { status: 422 });
  assert.throws(() => publicEvent(raw({ event: { ...fixture.meta.event, starts_at: "2027-02-30T10:00:00Z" } })), { status: 422 });
});

test("capacity, idempotent registration, cancellation, and attendance are transactionally protected", (t) => {
  const store = openEvents({ path: ":memory:", now: () => yearStart });
  t.after(() => store.close());
  const event = { ...publicEvent(raw()), capacity: 1 };
  const first = store.register(user, event);
  assert.equal(store.register(user, event).id, first.id);
  assert.equal(store.places(event), 0);
  assert.throws(() => store.register(other, event), { status: 409 });
  assert.throws(() => store.cancel(other, first.id), { status: 404 });
  assert.equal(store.cancel(user, first.id).state, "cancelled");
  const replacement = store.register(other, event);
  assert.throws(() => store.attendance(other, replacement.id, true), { status: 403 });
  assert.ok(store.attendance(administrator, replacement.id, true).attended_at);
  assert.throws(() => store.cancel(other, replacement.id), { status: 409 });
  assert.equal(store.roster(administrator, event.id, 0).length, 2);
  assert.deepEqual(store.roster(administrator, event.id, 0, "checked-in").map(row => row.id), [replacement.id]);
  assert.deepEqual(store.roster(administrator, event.id, 0, "cancelled").map(row => row.id), [first.id]);
  assert.deepEqual(store.roster(administrator, event.id, 0, "awaiting"), []);
  assert.throws(() => store.roster(other, event.id, 0, "checked-in"), { status: 403 });
  store.attendance(administrator, replacement.id, false);
  assert.deepEqual(store.roster(administrator, event.id, 0, "awaiting").map(row => row.id), [replacement.id]);
  assert.equal(store.mine(user)[0].state, "cancelled");
  assert.equal(Object.hasOwn(store.mine(other)[0], "user_id"), false);
});

test("external ticket events cannot issue a local free registration", (t) => {
  const store = openEvents({ path: ":memory:", now: () => yearStart });
  t.after(() => store.close());
  const event = publicEvent(raw({ event: { ...fixture.meta.event, ticket_url: "https://tickets.example.test/fixture" } }));
  assert.throws(() => store.register(user, event), { status: 409 });
});

test("operator roster supports ticket and registration-time filters, page size, totals and counts-only review", t => {
  let clock = yearStart;
  const store = openEvents({ path: ":memory:", now: () => clock });
  t.after(store.close);
  const event = { ...publicEvent(raw()), capacity: 4 };
  const first = store.register(user, event);
  clock += 1000;
  const second = store.register(other, event);
  store.attendance(administrator, second.id, true);
  assert.deepEqual(store.rosterPage(administrator, event.id, { from: clock }).registrations.map(row => row.id), [second.id]);
  assert.deepEqual(store.rosterPage(administrator, event.id, { tickets: "free" }).registrations.length, 2);
  assert.deepEqual(store.rosterPage(administrator, event.id, { tickets: "paid" }).registrations, []);
  const page = store.rosterPage(administrator, event.id, { limit: 1, summary: true });
  assert.equal(page.registrations[0].id, first.id);
  assert.equal(page.next_offset, 1);
  assert.deepEqual({ ...page.counts }, { total: 2, checked_in: 1, awaiting: 1, cancelled: 0 });
  const counts = store.rosterPage(administrator, event.id, { view: "counts" });
  assert.deepEqual(counts.registrations, []);
  assert.equal(counts.counts.checked_in, 1);
  assert.throws(() => store.rosterPage(user, event.id, { view: "counts" }), { status: 403 });
  const ticketEvent = { ...event,ticket_price:{ amount_minor:900,currency:"USD" } };
  const order = store.reserve({id:4},ticketEvent,randomUUID());
  store.payment({order_id:order.order_id,event_id:"fixture-payment",amount_minor:900,currency:"USD",status:"paid"},ticketEvent);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"paid"}).registrations.length,1);
  store.refund({order_id:order.order_id,refund_id:randomUUID(),provider_refund_id:"re_fixture_123",amount_minor:900,currency:"USD",status:"succeeded"});
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"refunded"}).registrations.length,1);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"paid"}).registrations.length,0);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"free"}).registrations.length,2);
});
