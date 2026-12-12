import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openLeads } from "../src/leads.mjs";

const manager = { id: 1, permissions: ["leads.manage"] };
const writer = { id: 2, permissions: ["leads.write"] };
const other = { id: 3, permissions: ["leads.read"] };

function fixture(t) {
  let fail = false;
  let calls = 0;
  const store = openLeads({ path: ":memory:", receiptSecret: "fixture-secret", now: () => Date.UTC(2026, 11, 9),
    crm: async () => { calls += 1; if (fail) throw new Error("CRM temporarily unavailable"); return { contact_id: 4 }; } });
  t.after(() => store.close());
  return { store, fail(value) { fail = value; }, calls: () => calls };
}
function submission(overrides = {}) {
  return { request_id: randomUUID(), email: "customer@example.test", name: "Customer",
    consent: true, consent_version: "fixture_v1", source: "website", message: "Can I request a visit?", ...overrides };
}

test("preserves a pending receipt and links to CRM once a retry succeeds", async (t) => {
  const app = fixture(t);
  const input = submission();
  app.fail(true);
  await assert.rejects(app.store.intake(input), /CRM temporarily unavailable/u);
  const pending = app.store.list(manager, { state: "receiving" }).at(0);
  assert.equal(pending.contact_id, null);
  assert.equal(app.store.stats().leads, 0);
  app.fail(false);
  const linked = await app.store.intake(input);
  assert.equal(linked.lead_id, pending.id);
  assert.equal(linked.contact_id, 4);
  assert.equal((await app.store.intake(input)).reused, true);
  assert.equal(app.calls(), 2);
  await assert.rejects(app.store.intake({ ...input, message: "Different inquiry" }), { status: 409 });
  await assert.rejects(app.store.intake(submission({ consent: false })), { status: 400 });
});

test("owner visibility, qualification, notes, due dates and concurrency checks", async (t) => {
  const { store } = fixture(t);
  const received = await store.intake(submission());
  assert.throws(() => store.get(writer, received.lead_id), { status: 404 });
  const linked = store.get(manager, received.lead_id).lead;
  assert.equal(Object.hasOwn(linked, "fingerprint"), false);
  assert.equal(Object.hasOwn(linked, "email"), false);
  const assigned = store.update(manager, linked.id, { expected_version: linked.version, owner_id: writer.id });
  assert.throws(() => store.update(writer, linked.id, { expected_version: linked.version, note: "Conflicting" }), { status: 409 });
  assert.throws(() => store.update(writer, linked.id, { expected_version: assigned.version, state: "won" }), { status: 409 });
  assert.throws(() => store.update(writer, linked.id, { expected_version: assigned.version, follow_up: "2026-12-09T09:00" }), { status: 400 });
  assert.throws(() => store.update(writer, linked.id, { expected_version: assigned.version, follow_up: "2026-02-30" }), { status: 400 });
  const qualified = store.update(writer, linked.id, { expected_version: assigned.version, state: "qualified",
    follow_up: "2026-12-08", note: "The owner requests a callback." });
  assert.throws(() => store.get(other, linked.id), { status: 404 });
  assert.equal(store.list(writer, { due: true }).at(0).state, "qualified");
  assert.equal(store.get(writer, linked.id).history.at(0).note, "The owner requests a callback.");
  store.update(writer, linked.id, { expected_version: qualified.version, state: "lost" });
  assert.deepEqual(store.list(writer, { due: true }), []);
});

test("lead continuation stays stable when filings arrive between pages and preserves ownership", async t => {
  const { store } = fixture(t);
  const older = await store.intake(submission());
  const later = await store.intake(submission());
  store.update(manager, older.lead_id, { expected_version: store.get(manager, older.lead_id).lead.version, owner_id: writer.id });
  store.update(manager, later.lead_id, { expected_version: store.get(manager, later.lead_id).lead.version, owner_id: writer.id });
  const [first] = store.list(writer, { limit: 1 });
  assert.equal(first.id, later.lead_id);
  await store.intake(submission());
  assert.deepEqual(store.list(writer, { before: first.id }).map(row => row.id), [older.lead_id]);
  assert.deepEqual(store.list(other, { before: first.id }), []);
  assert.throws(() => store.list(manager, { before: 0 }), { status: 400 });
});

test("lead queue selects owners, intake source, follow-up windows, unscheduled work and full state counts", async t => {
  const { store }=fixture(t);
  const first=await store.intake(submission({source:"forms"}));
  const second=await store.intake(submission({source:"website"}));
  store.update(manager,first.lead_id,{ expected_version:store.get(manager,first.lead_id).lead.version,owner_id:writer.id,
    follow_up:"2026-12-10T00:00:00Z" });
  assert.deepEqual(store.queue(manager,{owner:writer.id}).items.map(row=>row.id),[first.lead_id]);
  assert.deepEqual(store.queue(manager,{owner:"unassigned"}).items.map(row=>row.id),[second.lead_id]);
  assert.deepEqual(store.queue(manager,{source:"forms"}).items.map(row=>row.id),[first.lead_id]);
  assert.deepEqual(store.queue(manager,{followFrom:Date.UTC(2026,11,10),followUntil:Date.UTC(2026,11,11)}).items.map(row=>row.id),[first.lead_id]);
  assert.deepEqual(store.queue(manager,{missingFollowUp:true}).items.map(row=>row.id),[second.lead_id]);
  const counts=store.queue(manager,{limit:1,summary:true});
  assert.equal(counts.items.length,1);
  assert.equal(counts.states[0].count,2);
  assert.deepEqual(store.queue(other,{owner:writer.id,summary:true}).states,[]);
});


test("simultaneous intake retries share one CRM request and preserve the first receipt", async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let calls = 0;
  const store = openLeads({ path: ":memory:", receiptSecret: "fixture-secret",
    crm: async () => {
      calls++;
      started.resolve();
      return finish.promise;
    },
  });
  t.after(() => store.close());
  const input = submission();
  const first = store.intake(input);
  await started.promise;
  const duplicates = Array.from({ length: 9 }, () => store.intake(input));
  try {
    await assert.rejects(store.intake({ ...input, message: "Different inquiry" }), { status: 409 });
  } finally { finish.resolve({ contact_id: 7 }); }
  const [created, ...replays] = await Promise.all([first, ...duplicates]);
  assert.equal(created.reused, false);
  assert.ok(replays.every(receipt => receipt.reused && receipt.lead_id === created.lead_id && receipt.contact_id === 7));
  assert.equal(calls, 1);
  assert.equal(store.get(manager, created.lead_id).history.length, 1);
});
