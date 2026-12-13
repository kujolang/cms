import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openCrm } from "../src/crm.mjs";

const admin = { id: 1, permissions: ["*"] };
const sales = { id: 2, permissions: ["crm.write"] };
const colleague = { id: 3, permissions: ["crm.read"] };
const outsider = { id: 4, permissions: ["cms.write"] };
const day = 86_400_000;
function fixture(t) {
  let current = day * 20_000;
  const store = openCrm({ path: ":memory:", receiptSecret: "fixture-secret", now: () => current });
  t.after(() => store.close());
  return { store, age(days) { current += days * day; } };
}
function intake(override = {}) {
  return { source: "lead_manager", event_id: randomUUID(), email: "Reader@Example.test",
    name: "A new reader", consent: true, consent_version: "fixture_v1", ...override };
}

test("deduplicates contact intake without overwriting owned contact details", (t) => {
  const { store } = fixture(t);
  const existing = store.create(sales, { email: "reader@example.test", name: "Original name", tags: ["customer"] });
  const payload = intake();
  assert.deepEqual(store.capture(payload), { contact_id: existing.id, reused: false });
  assert.deepEqual(store.capture(payload), { contact_id: existing.id, reused: true });
  assert.throws(() => store.capture({ ...payload, name: "Different name" }), { status: 409 });
  assert.throws(() => store.capture(intake({ consent: false })), { status: 400 });
  const read = store.get(sales, existing.id);
  assert.equal(read.contact.name, "Original name");
  assert.deepEqual(read.contact.tags, ["customer"]);
  assert.equal(read.actions.filter((action) => action.kind === "opt_in").length, 1);
  assert.throws(() => store.get(colleague, existing.id), { status: 404 });
  assert.throws(() => store.list(outsider), { status: 403 });
});

test("organizations, tags, owner assignment and versioned communication history", (t) => {
  const { store } = fixture(t);
  const organization = store.createOrganization(admin, { name: "Harbor Homes", domain: "harbor.example" });
  assert.throws(() => store.createOrganization(colleague, { name: "Other" }), { status: 403 });
  const record = store.create(sales, { email: "prospect@example.test", name: "Harbor Inquiry", organization_id: organization.id });
  const tagged = store.update(sales, record.id, { expected_version: 1, tags: ["prospect", "business", "prospect"] });
  assert.deepEqual(tagged.tags, ["business", "prospect"]);
  assert.throws(() => store.record(sales, record.id, { expected_version: 1, kind: "call", details: "Old version" }), { status: 409 });
  store.record(sales, record.id, { expected_version: 2, kind: "call", details: "Asked about a second visit" });
  assert.equal(store.list(sales, { tag: "business" }).at(0).id, record.id);
  assert.deepEqual(store.list(sales, { organization: organization.id, tag: "business" }).map(row => row.id), [record.id]);
  assert.deepEqual(store.list(colleague, { organization: organization.id }), []);
  assert.deepEqual(store.list(admin, { organization: organization.id + 1 }), []);
  assert.throws(() => store.list(admin, { organization: -1 }), { status: 400 });
  assert.equal(store.get(sales, record.id).actions.at(0).kind, "call");
  store.update(admin, record.id, { expected_version: 3, owner_id: colleague.id });
  assert.throws(() => store.get(sales, record.id), { status: 404 });
  assert.equal(store.get(colleague, record.id).contact.organization_id, organization.id);
});

test("retention is opt-in and cannot resurrect a deleted source receipt on retry", (t) => {
  const app = fixture(t);
  const source = intake();
  const received = app.store.capture(source);
  app.age(100);
  assert.deepEqual(app.store.retention(admin, { days: 90 }), { applied: false, matched: 1 });
  assert.equal(app.store.get(admin, received.contact_id).contact.id, received.contact_id);
  assert.deepEqual(app.store.retention(admin, { days: 90, apply: true }), { applied: true, matched: 1 });
  assert.throws(() => app.store.capture(source), { status: 410 });
  assert.throws(() => app.store.get(admin, received.contact_id), { status: 404 });
});

test("ownership-scoped contacts support name, triage, multiple tags, cursor and totals", t => {
  const { store } = fixture(t);
  const first = store.create(sales,{ email:"one@example.test",name:"Harbor founder",tags:["red","blue"] });
  const second = store.create(sales,{ email:"two@example.test",name:"Harbor visitor",tags:["red"] });
  store.capture(intake({ email:"third@example.test",name:"Other unassigned" }));
  assert.deepEqual(store.contactsPage(sales,{ name:"HARBOR" }).contacts.map(row=>row.id),[first.id,second.id]);
  assert.equal(store.contactsPage(admin,{ unassigned:true }).contacts.length,1);
  assert.equal(store.contactsPage(sales,{ unassigned:true }).contacts.length,0);
  assert.deepEqual(store.contactsPage(sales,{ allTags:["blue","red"] }).contacts.map(row=>row.id),[first.id]);
  const page = store.contactsPage(sales,{ name:"harbor",limit:1,summary:true });
  assert.equal(page.total,2);
  assert.equal(page.next_after,first.id);
  assert.deepEqual(store.contactsPage(sales,{ name:"harbor",after:page.next_after }).contacts.map(row=>row.id),[second.id]);
  assert.equal(store.contactsPage(colleague,{ name:"harbor",summary:true }).total,0);
  const accented = store.create(sales, { email: "accented@example.test", name: "Élodie" });
  assert.deepEqual(store.contactsPage(sales, { name: "E\u0301LODIE", summary: true }).contacts.map(row => row.id), [accented.id]);
  assert.equal(store.contactsPage(colleague, { name: "e\u0301lodie", summary: true }).total, 0);
});

test("retention signals a remaining batch without deleting owned or recent contacts", t => {
  const { store, age } = fixture(t);
  const owned = store.create(sales, { email: "owned@example.test", name: "Owned contact" });
  for (let index = 0; index < 101; index += 1) store.capture(intake({ email: `old-${index}@example.test` }));
  age(100);
  const recent = store.capture(intake({ email: "recent@example.test" }));
  assert.deepEqual(store.retention(admin, { days: 90 }), { applied: false, matched: 100, more_available: true });
  assert.deepEqual(store.retention(admin, { days: 90, apply: true }), { applied: true, matched: 100, more_available: true });
  assert.deepEqual(store.retention(admin, { days: 90 }), { applied: false, matched: 1 });
  assert.deepEqual(store.retention(admin, { days: 90, apply: true }), { applied: true, matched: 1 });
  assert.equal(store.get(admin, owned.id).contact.id, owned.id);
  assert.equal(store.get(admin, recent.contact_id).contact.id, recent.contact_id);
});
