import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { candidateSlots, compileSchedule, DAY } from "../src/schedule.mjs";
import { createBookingStore } from "../src/store.mjs";

const schedule = compileSchedule({
  schema: "kujo.cms.bookings/v1", advance_minutes: 30, horizon_days: 90,
  services: [{ id: "visit", name: "Visit", duration_minutes: 30, step_minutes: 30 },
    { id: "call", name: "Call", duration_minutes: 45, step_minutes: 15 }],
  staff: [{ id: "mira", name: "Mira", time_zone: "America/Detroit", services: ["visit", "call"],
    hours: { sun: [["00:00", "04:00"]], wed: [["09:00", "17:00"]] } }],
});

function day(date, now) {
  return candidateSlots(schedule, { serviceId: "visit", staffId: "mira", date, now: Date.parse(now) });
}
test("DST skips non-existent and crossing wall times and distinguishes repeated hours", () => {
  const spring = day("2026-03-08", "2026-03-06T00:00:00Z").map(({ start }) => new Date(start).toISOString());
  assert.ok(!spring.includes("2026-03-08T06:30:00.000Z"));
  assert.ok(spring.includes("2026-03-08T07:00:00.000Z"));
  const autumn = day("2026-11-01", "2026-10-31T00:00:00Z").map(({ start }) => new Date(start).toISOString());
  assert.ok(autumn.includes("2026-11-01T05:00:00.000Z"));
  assert.ok(autumn.includes("2026-11-01T06:00:00.000Z"));
  assert.ok(!autumn.includes("2026-11-01T05:30:00.000Z"));
});

function fixture(t) {
  let date = Date.parse("2026-12-08T12:00:00Z");
  const store = createBookingStore({ path: ":memory:", schedule, secret: "booking-fixture-secret-booking-fixture",
    publicOrigin: "https://bookings.example.test", now: () => date });
  t.after(() => store.close());
  const fields = () => ({ request_id: randomUUID(), service_id: "visit", staff_id: "mira", starts_at: "2026-12-09T14:00:00.000Z",
    customer: "Test Customer", email: "customer@example.test", consent: true, consentVersion: "fixture_v1" });
  return { store, fields, advance: (days) => { date += days * DAY; } };
}

test("retries are idempotent, overlapping staff intervals conflict across services and cancellation frees a slot", (t) => {
  const { store, fields } = fixture(t);
  const input = fields();
  const first = store.reserve(input);
  assert.equal(store.reserve(input).reused, true);
  assert.throws(() => store.reserve({ ...input, customer: "Changed" }), { status: 409 });
  const overlap = { ...fields(), service_id: "call", starts_at: "2026-12-09T14:15:00.000Z" };
  assert.throws(() => store.reserve(overlap), { status: 409 });
  const link = new URL(first.cancel_url);
  assert.throws(() => store.cancelPublic(first.booking.id, "unknown"), { status: 404 });
  assert.equal(store.cancelPublic(first.booking.id, link.searchParams.get("token")).state, "cancelled");
  assert.equal(store.cancelPublic(first.booking.id, link.searchParams.get("token")).state, "cancelled");
  assert.equal(store.reserve(overlap).booking.state, "confirmed");
});

test("operator permission protects customer details and redaction preserves the reservation history", (t) => {
  const app = fixture(t);
  const manager = { id: 1, permissions: ["bookings.manage"] };
  const range = { from: Date.parse("2026-12-09"), until: Date.parse("2026-12-10") };
  app.store.reserve(app.fields());
  assert.throws(() => app.store.list({ permissions: ["cms.write"] }, range), { status: 403 });
  assert.equal(app.store.list(manager, range).at(0).customer, "Test Customer");
  app.advance(100);
  assert.deepEqual(app.store.retention(manager, { days: 90 }), { matched: 1, applied: false });
  assert.deepEqual(app.store.retention(manager, { days: 90, apply: true }), { matched: 1, applied: true });
  assert.equal(app.store.list(manager, range).at(0).email, "");
});
