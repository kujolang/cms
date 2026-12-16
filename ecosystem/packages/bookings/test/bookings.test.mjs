import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { candidateSlots, compileSchedule, DAY } from "../src/schedule.mjs";
import { createBookingStore } from "../src/store.mjs";

const policy = {
  schema: "kujo.cms.bookings/v1", advance_minutes: 30, horizon_days: 90,
  services: [{ id: "visit", name: "Visit", duration_minutes: 30, step_minutes: 30 },
    { id: "call", name: "Call", duration_minutes: 45, step_minutes: 15 }],
  staff: [{ id: "mira", name: "Mira", time_zone: "America/Detroit", services: ["visit", "call"],
    hours: { sun: [["00:00", "04:00"]], wed: [["09:00", "17:00"]] } }],
};
const schedule = compileSchedule(policy);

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

test("dated closures apply in staff local time and preserve adjacent and unrelated slots", () => {
  const west = { ...policy.staff[0], id: "west", time_zone: "America/Los_Angeles" };
  const configured = compileSchedule({ ...policy, staff: [...policy.staff, west], closures: [
    { date: "2026-11-01", staff_id: "mira", start: "01:00", end: "01:30" },
    { date: "2026-12-09", staff_id: "mira", service_id: "call", start: "10:00", end: "11:00" },
    { date: "2026-12-09", service_id: "visit" },
    { date: "2026-12-16" },
  ] });
  const slots = (date, staffId, serviceId) => candidateSlots(configured, {
    date, staffId, serviceId, now: Date.parse("2026-10-31T00:00:00Z"),
  }).map(({ start }) => new Date(start).toISOString());
  const repeat = slots("2026-11-01", "mira", "visit");
  assert.ok(!repeat.includes("2026-11-01T05:00:00.000Z"));
  assert.ok(!repeat.includes("2026-11-01T06:00:00.000Z"));
  assert.ok(repeat.includes("2026-11-01T04:30:00.000Z"));
  assert.ok(repeat.includes("2026-11-01T06:30:00.000Z"));
  const east = slots("2026-12-09", "mira", "call");
  assert.ok(east.includes("2026-12-09T14:15:00.000Z"));
  assert.ok(!east.includes("2026-12-09T14:30:00.000Z"));
  assert.ok(!east.includes("2026-12-09T15:45:00.000Z"));
  assert.ok(east.includes("2026-12-09T16:00:00.000Z"));
  assert.ok(slots("2026-12-09", "west", "call").includes("2026-12-09T18:00:00.000Z"));
  assert.deepEqual(slots("2026-12-09", "west", "visit"), []);
  assert.deepEqual(slots("2026-12-16", "mira", "call"), []);
});

test("invalid closure dates, scopes and partial-day windows fail at startup", () => {
  for (const closure of [
    { date: "2026-02-29" },
    { date: "2026-12-09", staff_id: "unknown" },
    { date: "2026-12-09", service_id: "unknown" },
    { date: "2026-12-09", staff: "mira" },
    { date: "2026-12-09", start: "09:00" },
    { date: "2026-12-09", start: "23:00", end: "01:00" },
    { date: "2026-12-09", start: "09:02", end: "10:00" },
  ]) {
    assert.throws(() => compileSchedule({ ...policy, closures: [closure] }), { status: 400 });
  }
  assert.throws(() => compileSchedule({ ...policy, closures: null }), { status: 400 });
  assert.throws(() => compileSchedule({ ...policy, staff: [{ ...policy.staff[0], services: ["visit"] }],
    closures: [{ date: "2026-12-09", staff_id: "mira", service_id: "call" }],
  }), { status: 400 });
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

test("adding a closure leaves a prior reservation confirmed and cancellable after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bookings-closure-"));
  const options = { path: join(directory, "bookings.sqlite"), secret: "booking-fixture-secret-booking-fixture",
    publicOrigin: "https://bookings.example.test", now: () => Date.parse("2026-12-08T12:00:00Z") };
  const input = { request_id: randomUUID(), service_id: "visit", staff_id: "mira", starts_at: "2026-12-09T14:00:00.000Z",
    customer: "Fixture Customer", email: "customer@example.test", consent: true, consentVersion: "fixture_v1" };
  let store;
  try {
    store = createBookingStore({ ...options, schedule });
    const first = store.reserve(input);
    store.close();
    store = null;
    const closed = compileSchedule({ ...policy, closures: [{ date: "2026-12-09", staff_id: "mira" }] });
    store = createBookingStore({ ...options, schedule: closed });
    assert.deepEqual(store.availability("visit", "mira", "2026-12-09").slots, []);
    assert.deepEqual(store.reserve(input), { ...first, reused: true });
    assert.throws(() => store.reserve({ ...input, request_id: randomUUID(), starts_at: "2026-12-09T15:00:00.000Z" }), { status: 409 });
    const link = new URL(first.cancel_url);
    assert.equal(store.cancelPublic(first.booking.id, link.searchParams.get("token")).state, "cancelled");
    assert.deepEqual(store.availability("visit", "mira", "2026-12-09").slots, []);
  } finally {
    store?.close();
    await rm(directory, { recursive: true, force: true });
  }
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

test("a shift list includes overlapping bookings and filters staff and cancellation state", t => {
  const { store, fields } = fixture(t);
  const staff = { id: 1, permissions: ["bookings.manage"] };
  const reservation = store.reserve(fields()).booking;
  const from = Date.parse(reservation.starts_at) + 60_000;
  const until = Date.parse(reservation.ends_at) + 60_000;
  assert.deepEqual(store.list(staff, { from, until, staff: "mira", state: "confirmed" }).map(row => row.id), [reservation.id]);
  assert.deepEqual(store.list(staff, { from, until, staff: "another-staffer" }), []);
  assert.deepEqual(store.list(staff, { from: Date.parse(reservation.ends_at), until }), []);
  assert.deepEqual(store.list(staff, { from, until, state: "cancelled" }), []);
  store.cancelOperator(staff, reservation.id);
  assert.deepEqual(store.list(staff, { from, until, state: "cancelled" }).map(row => row.id), [reservation.id]);
  assert.throws(() => store.list(staff, { from, until, state: "unknown" }), { status: 400 });
});

test("shift reports narrow service and zone, omit personal fields, paginate and count overlapping work", t => {
  const { store, fields } = fixture(t);
  const staff = { id: 1, permissions: ["bookings.read"] };
  const first = store.reserve(fields()).booking;
  store.reserve({ ...fields(), starts_at: "2026-12-09T15:00:00.000Z" });
  const range = { from: Date.parse(first.starts_at) + 60_000, until: Date.parse("2026-12-09T16:00:00.000Z") };
  assert.equal(store.shift(staff, { ...range, service: "visit" }).bookings.length, 2);
  assert.equal(store.shift(staff, { ...range, service: "call" }).bookings.length, 0);
  assert.equal(store.shift(staff, { ...range, zone: first.time_zone }).bookings.length, 2);
  assert.equal(store.shift(staff, { ...range, zone: "UTC" }).bookings.length, 0);
  const page = store.shift(staff, { ...range, view: "schedule", limit: 1, summary: true });
  assert.equal(Object.hasOwn(page.bookings[0], "customer"), false);
  assert.equal(Object.hasOwn(page.bookings[0], "email"), false);
  assert.equal(page.next_offset, 1);
  assert.equal(store.shift(staff, { ...range, offset: page.next_offset, limit: 1 }).bookings.length, 1);
  assert.deepEqual({ ...page.totals }, { appointments: 2, booked_minutes: 2 * (Date.parse(first.ends_at) - Date.parse(first.starts_at)) / 60_000 - 1 });
});

test("retention reports whether another batch remains without applying its lookahead row", t => {
  const { store, fields, advance } = fixture(t);
  const manager = { id: 1, permissions: ["bookings.manage"] };
  const { slots } = store.availability("visit", "mira", "2026-12-09");
  for (let week = 0; week < 7; week += 1) {
    const date = new Date(Date.parse("2026-12-09") + week * 7 * DAY).toISOString().slice(0, 10);
    for (const { starts_at } of store.availability("visit", "mira", date).slots.slice(0, week === 6 ? 5 : slots.length)) {
      store.reserve({ ...fields(), starts_at });
    }
  }
  advance(140);
  assert.deepEqual(store.retention(manager, { days: 90 }), { matched: 100, applied: false, more_available: true });
  assert.deepEqual(store.retention(manager, { days: 90, apply: true }), { matched: 100, applied: true, more_available: true });
  assert.deepEqual(store.retention(manager, { days: 90 }), { matched: 1, applied: false });
  assert.deepEqual(store.retention(manager, { days: 90, apply: true }), { matched: 1, applied: true });
  assert.deepEqual(store.retention(manager, { days: 90 }), { matched: 0, applied: false });
});

test("self-service moves keep the original booking on conflict and reject stale or cancelled changes", t=>{
  const {store,fields}=fixture(t);
  const input=fields();
  const booked=store.reserve(input);
  const id=booked.booking.id;
  const token=new URL(booked.reschedule_url).searchParams.get("token");
  const cancel=new URL(booked.cancel_url).searchParams.get("token");
  assert.throws(()=>store.moveOptions(id,cancel),{status:404});
  const starts_at="2026-12-09T15:00:00.000Z";
  const busy=store.reserve({...fields(),starts_at});
  const move={id,token,expected_start:input.starts_at,starts_at};
  assert.throws(()=>store.reschedule(move),{status:409});
  assert.equal(store.moveOptions(id,token).booking.starts_at,input.starts_at);
  store.cancelPublic(busy.booking.id,new URL(busy.cancel_url).searchParams.get("token"));
  assert.equal(store.reschedule(move).starts_at,starts_at);
  assert.equal(store.reserve(input).booking.starts_at,starts_at);
  assert.throws(()=>store.reschedule(move),{status:409});
  assert.ok(store.reserve(fields()).booking.id);
  store.cancelPublic(id,cancel);
  assert.throws(()=>store.moveOptions(id,token),{status:409});
});
