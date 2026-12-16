import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createMembershipClient } from "../src/client.mjs";
import { openMemberships } from "../src/memberships.mjs";

const manager = { id: 1, permissions: ["memberships.manage"] };
const user = { id: 2, permissions: [] };
const outsider = { id: 3, permissions: [] };
const start = Date.UTC(2026, 11, 9, 10);
const iso = (value) => new Date(value).toISOString();
const tier = (key, rank) => ({ key, name: key, rank, active: true, expected_version: 0 });
const resource = (key, rule) => ({ key, title: "Private reading", summary: "A member resource", body: "Private member text",
  rule, active: true, expected_version: 0 });
function fixture(t) {
  let date = start;
  const store = openMemberships({ path: ":memory:", now: () => date });
  t.after(() => store.close());
  store.setTier(manager, tier("bronze", 1));
  store.setTier(manager, tier("gold", 3));
  store.setResource(manager, resource("gold-reading", { mode: "minimum_rank", rank: 3 }));
  store.setResource(manager, resource("bronze-only", { mode: "tiers", keys: ["bronze"] }));
  return { store, travel: (next) => { date = next; },
    grant: (overrides = {}) => ({ request_id: randomUUID(), subject: user.id, tier: "gold", expires_at: iso(start + 1000), ...overrides }) };
}

test("private resources require current qualifying grants and deny even unentitled managers", (t) => {
  const { store, grant, travel } = fixture(t);
  const request = grant({ starts_at: iso(start + 100) });
  store.grant(manager, request);
  assert.deepEqual(store.listResources(user), []);
  const inventory = store.manageResources(manager, 0);
  assert.deepEqual(inventory.resources.map(row => [row.key, row.version]), [["bronze-only", 1], ["gold-reading", 1]]);
  assert.ok(inventory.resources.every(row => !Object.hasOwn(row, "body")));
  assert.equal(inventory.next_offset, null);
  assert.deepEqual(store.manageResources(manager, 0, { active: false }).resources, []);
  assert.deepEqual(store.manageResources(manager, 0, { mode: "tiers", tier: "bronze" }).resources.map(row => row.key), ["bronze-only"]);
  assert.deepEqual(store.manageResources(manager, 0, { tier: "gold" }).resources, []);
  assert.deepEqual(store.manageResources(manager, 0, { maximum_rank: 3 }).resources.map(row => row.key), ["gold-reading"]);
  assert.deepEqual(store.manageResources(manager, 0, { maximum_rank: 2 }).resources, []);
  assert.equal(store.manageResources(manager, 0, { q: "READING" }).resources.length, 2);
  assert.deepEqual(store.manageResources(manager, 0, { q: "member text" }).resources, []);
  store.setResource(manager, { ...resource("accented", { mode: "minimum_rank", rank: 1 }), title: "Éditorial" });
  assert.deepEqual(store.manageResources(manager, 0, { q: " e\u0301DITORIAL " }).resources.map(row => row.key), ["accented"]);
  store.setResource(manager, { ...resource("retired", { mode: "minimum_rank", rank: 1 }), active: false });
  assert.deepEqual(store.manageResources(manager, 0, { active: false }).resources.map(row => row.key), ["retired"]);
  assert.equal(store.manageResources(manager, 0, { active: true }).resources.length, 3);
  assert.throws(() => store.manageResources(user, 0), { status: 403 });
  assert.throws(() => store.readResource(manager, "gold-reading"), { status: 404 });
  travel(start + 100);
  assert.equal(store.readResource(user, "gold-reading").body, "Private member text");
  assert.throws(() => store.readResource(user, "bronze-only"), { status: 404 });
  assert.throws(() => store.readResource(outsider, "gold-reading"), { status: 404 });
  assert.equal(Object.hasOwn(store.listResources(user).at(0), "body"), false);
  travel(start + 1000);
  assert.throws(() => store.readResource(user, "gold-reading"), { status: 404 });
});

test("grants are idempotent and revocation respects alternative grants", (t) => {
  const { store, grant } = fixture(t);
  const payload = grant({ starts_at: iso(start) });
  const initial = store.grant(manager, payload);
  assert.equal(store.grant(manager, payload).grant.id, initial.grant.id);
  const { starts_at, ...changed } = payload;
  assert.equal(starts_at, iso(start));
  assert.throws(() => store.grant(manager, changed), { status: 409 });
  assert.throws(() => store.grant(user, grant()), { status: 403 });
  store.grant(manager, grant());
  assert.throws(() => store.revoke(manager, initial.grant.id, { expected_version: 0 }), { status: 409 });
  store.revoke(manager, initial.grant.id, { expected_version: 1 });
  assert.equal(store.readResource(user, "gold-reading").key, "gold-reading");
  store.setTier(manager, { ...tier("gold", 3), active: false, expected_version: 1 });
  assert.throws(() => store.readResource(user, "gold-reading"), { status: 404 });
  assert.deepEqual(store.account(user).tiers, []);
  assert.throws(() => store.audit(user, 0), { status: 403 });
});

test("server client validates fixed private origin and refuses redirects or unverified responses", async (t) => {
  assert.throws(() => createMembershipClient("http://public.example.test"), /HTTPS/u);
  assert.throws(() => createMembershipClient("https://user:secret@private.example.test"), /HTTPS/u);
  let mode = "redirect";
  const server = createServer((request, response) => {
    if (mode === "redirect") return response.writeHead(302, { location: "/wrong-target" }).end();
    return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ key: "wrong-resource", title: "Unverified", body: "Not a response to the requested key." }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = createMembershipClient("http://127.0.0.1:" + server.address().port);
  assert.equal(await client.resource("gold-reading", "invalid-session"), null);
  const token = "cms_session_" + randomBytes(32).toString("hex");
  await assert.rejects(client.resource("gold-reading", token));
  mode = "wrong-resource";
  await assert.rejects(client.resource("gold-reading", token), /not be verified/u);
});

test("scoped subscription snapshots ignore stale revisions and revoke only their own source", (t) => {
  const store = openMemberships({ path: ":memory:", now: () => start, subscriptionTiers: ["gold"] });
  t.after(() => store.close());
  store.setTier(manager, tier("gold", 3));
  store.setTier(manager, tier("bronze", 1));
  store.setResource(manager, resource("gold-reading", { mode: "tiers", keys: ["gold"] }));
  const expiry = iso(start + 1000);
  const input = { subject: user.id, tier: "gold", active_until: expiry, revision: 1 };
  assert.throws(() => store.syncSubscription("sub_invalid", { ...input, tier: "bronze" }), { status: 403 });
  assert.deepEqual(store.syncSubscription("sub_one", input), { applied: true, stale: false, revision: 1, active: true });
  assert.deepEqual(store.syncSubscription("sub_one", input), { applied: false, stale: false, revision: 1, active: true });
  assert.throws(() => store.syncSubscription("sub_one", { ...input, subject: outsider.id, revision: 2 }), { status: 409 });
  assert.throws(() => store.syncSubscription("sub_one", { ...input, active_until: null }), { status: 409 });
  store.syncSubscription("sub_two", input);
  assert.equal(store.syncSubscription("sub_one", { ...input, active_until: null, revision: 2 }).active, false);
  assert.deepEqual(store.syncSubscription("sub_one", input), { applied: false, stale: true, revision: 2, active: false });
  assert.equal(store.readResource(user, "gold-reading").key, "gold-reading");
  store.grant(manager, { request_id: randomUUID(), subject: user.id, tier: "gold", expires_at: expiry });
  store.syncSubscription("sub_two", { ...input, active_until: null, revision: 2 });
  assert.equal(store.readResource(user, "gold-reading").key, "gold-reading");
  assert.equal(store.stats().active_grants, 1);
});


test("resource inventory supports a legacy database above the current write ceiling", t => {
  const directory = mkdtempSync(join(tmpdir(), "kujo-members-"));
  const path = join(directory, "members.db");
  const store = openMemberships({ path });
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(`WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < 1101)
      INSERT INTO resources SELECT 'legacy-' || n, 'Title', 'Summary', 'Body', '{"mode":"minimum_rank","rank":1}', 1, 1, 0 FROM rows`);
  } finally { legacy.close(); }
  assert.equal(store.manageResources(manager, 900).next_offset, 1000);
  const last = store.manageResources(manager, 1000);
  assert.equal(last.resources.length, 100);
  assert.equal(last.next_offset, null);
  assert.equal(last.truncated, true);
});

test("a support access check follows overlapping grants, rules and expiry without returning member content",t=>{
  const {store,grant,travel}=fixture(t);
  const check=()=>store.explainAccess(manager,user.id,"gold-reading");
  assert.throws(()=>store.explainAccess(user,user.id,"gold-reading"),{status:403});
  assert.equal(check().reason,"no_current_grant");
  store.grant(manager,grant({tier:"bronze"}));
  assert.equal(check().reason,"tier_mismatch");
  store.grant(manager,grant());
  store.grant(manager,grant({expires_at:iso(start+5000)}));
  assert.deepEqual(check().qualifying_tiers,["gold"]);
  assert.equal(check().current_grants_until,iso(start+5000));
  assert.doesNotMatch(JSON.stringify(check()),/Private member text|Private reading/);
  travel(start+5000);
  assert.equal(check().allowed,false);
});
