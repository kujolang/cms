import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openEvents, publicEvent } from "../src/events.mjs";
import { createEventsServer } from "../src/server.mjs";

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

  // Returning attendees retain their registration ID when the event switches to free admission.
  const returning = store.register({id:4}, event);
  assert.equal(returning.id, store.ticket(order.order_id).registration_id);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"refunded"}).registrations.length,0);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"free",view:"counts"}).counts.total,3);
  store.cancel({id:4}, returning.id);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"refunded"}).registrations.length,0);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"free",attendance:"cancelled"}).registrations[0].id,returning.id);
  const secondTicket = store.reserve({id:4},ticketEvent,randomUUID());
  store.payment({order_id:secondTicket.order_id,event_id:"fixture-payment-second",amount_minor:900,currency:"USD",status:"paid"},ticketEvent);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"paid"}).registrations[0].id,returning.id);
  assert.equal(store.rosterPage(administrator,event.id,{tickets:"refunded"}).registrations.length,0);
});

test("opening an existing events database preserves paid and refunded roster evidence", t => {
  const root = mkdtempSync(join(tmpdir(), "kujo-events-roster-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "events.sqlite");
  const event = { ...publicEvent(raw()), capacity: 4, ticket_price: { amount_minor: 500, currency: "USD" } };
  const initial = openEvents({ path, now: () => yearStart });
  for (const actor of [user, other]) {
    const order = initial.reserve(actor, event, randomUUID());
    initial.payment({ order_id: order.order_id, event_id: "legacy-payment-" + actor.id,
      amount_minor: 500, currency: "USD", status: "paid" }, event);
    if (actor.id === other.id) initial.refund({ order_id: order.order_id, refund_id: randomUUID(),
      provider_refund_id: "re_legacy_other", amount_minor: 500, currency: "USD", status: "succeeded" });
  }
  initial.close();
  const oldSchema = new DatabaseSync(path);
  oldSchema.exec("DROP TABLE registration_ticket_kinds; DROP INDEX ticket_roster_association;");
  oldSchema.close();

  const reopened = openEvents({ path, now: () => yearStart });
  t.after(reopened.close);
  assert.equal(reopened.rosterPage(administrator, event.id, { tickets: "paid", view: "counts" }).counts.total, 1);
  assert.equal(reopened.rosterPage(administrator, event.id, { tickets: "refunded", view: "counts" }).counts.total, 1);
  assert.equal(reopened.rosterPage(administrator, event.id, { tickets: "free", view: "counts" }).counts.total, 0);
});

test("attendees can paginate their own registration history beyond the default 100", async t => {
  const directory = mkdtempSync(join(tmpdir(), "event-history-"));
  const databasePath = join(directory, "events.sqlite");
  const session = "cms_session_" + "a".repeat(64);
  const cms = createServer((request, response) => {
    const authenticated = request.url === "/v1/auth/me" && request.headers["x-cms-session"] === session;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, data: { authenticated, user: { ...user, status: "active" } } }));
  });
  let api;
  t.after(async () => {
    for (const server of [api, cms]) {
      if (server?.listening) await new Promise(resolve => server.close(resolve));
    }
    rmSync(directory, { recursive: true, force: true });
  });
  const seed = openEvents({ path: databasePath, now: () => yearStart });
  const event = publicEvent(raw());
  let foreign;
  try {
    for (let index = 0; index < 101; index += 1) seed.register(user, { ...event, id: index + 1 });
    foreign = seed.register(other, { ...event, id: 102 }).id;
  } finally {
    seed.close();
  }
  cms.listen(0, "127.0.0.1");
  await once(cms, "listening");
  api = createEventsServer({
    cmsOrigin: "http://127.0.0.1:" + cms.address().port,
    statusBearer: "fixture-status-bearer-for-event-history",
    databasePath,
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const get = suffix => fetch("http://127.0.0.1:" + api.address().port + "/v1/me/registrations" + suffix,
    { headers: { authorization: "Bearer " + session } });
  const first = await (await get("")).json();
  assert.equal(first.registrations.length, 100);
  assert.equal(first.next_offset, 100);
  const last = await (await get("?limit=2&offset=" + first.next_offset)).json();
  assert.equal(last.registrations.length, 1);
  assert.equal(last.next_offset, null);
  const ids = [...first.registrations, ...last.registrations].map(item => item.id);
  assert.equal(new Set(ids).size, 101);
  assert.ok(!ids.includes(foreign));
  assert.equal((await get("?offset=0&offset=1")).status, 400);
  assert.equal((await get("?limit=101")).status, 400);
});

test("free event waitlist protects order, reports schedule changes and releases expired priority",t=>{
  let clock=yearStart;
  const store=openEvents({path:":memory:",now:()=>clock});
  t.after(()=>store.close());
  const event={...publicEvent(raw()),capacity:1};
  const first=store.register(user,event);
  assert.throws(()=>store.waitlist(user,event,"join"),{status:409});
  assert.equal(store.waitlist(other,event,"join").position,1);
  assert.equal(store.waitlist(other,event,"join").position,1);
  assert.equal(store.waitlist(administrator,event,"join").position,2);
  const moved={...event,venue:{name:"New address",address:"Other street"}};
  assert.equal(store.waitlist(other,moved).schedule_changed,true);
  assert.equal(store.waitlist(user,moved).schedule_changed,true);
  store.cancel(user,first.id);
  assert.equal(store.places(event),0);
  assert.equal(store.waitlist(other,event).can_register,true);
  assert.throws(()=>store.register(administrator,event),{status:409});
  assert.equal(store.waitlist(other,event,"leave").position,null);
  assert.equal(store.waitlist(administrator,event).position,1);
  clock+=86400001;
  assert.equal(store.places(event),1);
  assert.equal(store.register(user,event).state,"registered");
  assert.throws(()=>store.waitlist(other,{...event,ticket_url:"https://tickets.example"},"join"),{status:409});
});
