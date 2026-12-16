import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { openPrivacy } from "../src/privacy.mjs";

const manager = { id: 1, permissions: ["privacy.manage"] };
const auditor = { id: 2, permissions: ["privacy.read"] };
const subject = { id: 3, email: "subject@example.test", username: "fictional", password_hash: "omitted", permissions: ["profile.read"] };
const another = { id: 4, permissions: ["profile.read"] };
const DAY = 86_400_000;
const config = {
  purposes: [{ key: "usage", label: "Usage", description: "Optional usage data." }],
  retention: { consent_days: 30, requests_days: 30, audit_days: 30 },
};

function fixture(t) {
  let time = Date.UTC(2026, 11, 9);
  const store = openPrivacy({ path: ":memory:", retentionSecret: randomBytes(32).toString("hex"), now: () => time });
  t.after(() => store.close());
  return { store, advance: (days) => { time += days * DAY; } };
}

test("policy revisions and consent compare-and-set require renewed, separately recorded grants", (t) => {
  const { store } = fixture(t);
  assert.deepEqual(store.currentConsent(subject), { policy: 0, revision: 0, effective: [] });
  assert.throws(() => store.updatePolicy(subject, { ...config, expected_version: 0 }), { status: 403 });
  assert.throws(() => store.updatePolicy(manager, { ...config, purposes: Array(1), expected_version: 0 }), { status: 400 });
  const first = store.updatePolicy(manager, { ...config, expected_version: 0 });
  const grant = store.recordConsent(subject, { expected_policy: first.version, expected_revision: 0, grants: ["usage"] });
  assert.deepEqual(store.currentConsent(subject).effective, ["usage"]);
  assert.throws(() => store.recordConsent(subject, { expected_policy: 1, expected_revision: 0, grants: [] }), { status: 409 });
  const second = store.updatePolicy(manager, { ...config, expected_version: first.version });
  assert.deepEqual(store.currentConsent(subject).effective, []);
  assert.throws(() => store.recordConsent(subject, { expected_policy: first.version, expected_revision: grant.revision, grants: [] }), { status: 409 });
  assert.throws(() => store.recordConsent(subject, { expected_policy: second.version, expected_revision: grant.revision, grants: ["unknown"] }), { status: 400 });
  store.recordConsent(subject, { expected_policy: second.version, expected_revision: grant.revision, grants: [] });
  assert.equal(store.audit(auditor, 0).at(0).action, "consent.withdrawn");
});

test("request review and exports restrict subject data and omit credentials", (t) => {
  const { store } = fixture(t);
  const opened = store.request(subject, "export").request;
  assert.equal(store.request(subject, "export").reused, true);
  assert.throws(() => store.export(subject, opened.id), { status: 409 });
  assert.throws(() => store.detail(another, opened.id), { status: 404 });
  assert.throws(() => store.decide(auditor, opened.id, { expected_version: 1, decision: "approve" }), { status: 403 });
  const ownReview = store.request(manager, "export").request;
  assert.throws(() => store.decide(manager, ownReview.id, { expected_version: 1, decision: "approve" }), { status: 403 });
  store.decide(manager, opened.id, { expected_version: 1, decision: "approve" });
  assert.deepEqual(store.list(auditor,0,true,{state:"approved",kind:"export"}).map(({id})=>id),[opened.id]);
  assert.deepEqual(store.list(another,0,false,{state:"approved",kind:"export"}),[]);
  assert.throws(() => store.list(subject,0,true,{state:"approved"}), {status:403});
  assert.throws(() => store.list(auditor,0,true,{kind:"unexpected"}), {status:400});
  assert.throws(() => store.export(manager, opened.id), { status: 404 });
  const data = store.export(subject, opened.id);
  assert.deepEqual(data.subject, { id: subject.id, username: subject.username, email: subject.email });
  assert.equal(data.requests.find((row) => row.id === opened.id).state, "completed");
  assert.equal(Object.hasOwn(data.subject, "password_hash"), false);
});

test("explicit approved deletion reports only verified consent erasure and can be retried", (t) => {
  const { store } = fixture(t);
  store.updatePolicy(manager, { ...config, expected_version: 0 });
  store.recordConsent(subject, { expected_policy: 1, expected_revision: 0, grants: ["usage"] });
  const open = store.request(subject, "deletion").request;
  assert.throws(() => store.erase(manager, open.id, { expected_version: 1, apply: true }), { status: 409 });
  store.decide(manager, open.id, { expected_version: open.version, decision: "approve" });
  assert.throws(() => store.erase(manager, open.id, { expected_version: 2, apply: false }), { status: 400 });
  const result = store.erase(manager, open.id, { expected_version: 2, apply: true });
  assert.deepEqual(result, { request_id: open.id, scope: "privacy_manager.consent", external_state: "not_evaluated", erased: 1, reused: false });
  assert.deepEqual(store.currentConsent(subject).effective, []);
  assert.equal(store.erase(manager, open.id, { expected_version: 2, apply: true }).reused, true);
});

test("signed retention plans exclude open requests and reject stale candidate sets", (t) => {
  const app = fixture(t);
  const { store } = app;
  store.updatePolicy(manager, { ...config, expected_version: 0 });
  store.recordConsent(subject, { expected_policy: 1, expected_revision: 0, grants: ["usage"] });
  const denied = store.request(subject, "export").request;
  store.decide(manager, denied.id, { expected_version: 1, decision: "deny", reason: "outside_scope" });
  const open = store.request(subject, "deletion").request;
  app.advance(31);
  assert.deepEqual(store.currentConsent(subject).effective, []);
  const preview = store.retention(manager, { expected_policy: 1 });
  assert.equal(preview.counts.consents, 1);
  assert.equal(preview.counts.requests, 1);
  assert.throws(() => store.retention(manager, { expected_policy: 1, apply: true, signature: "0".repeat(64) }), { status: 409 });
  assert.equal(store.retention(manager, { expected_policy: 1, apply: true, signature: preview.signature }).applied, true);
  assert.throws(() => store.retention(manager, { expected_policy: 1, apply: true, signature: preview.signature }), { status: 409 });
  assert.equal(store.detail(subject, open.id).state, "requested");
});

test("request pages, summaries and action discovery keep the exact existing access boundaries",t=>{
  const {store,advance}=fixture(t);
  const first=store.request(subject,"export").request;
  advance(1);
  const newest=store.request(subject,"deletion").request;
  assert.equal(store.list(subject,0,false,{limit:1})[0].id,newest.id);
  assert.deepEqual(store.list(subject,0,false,{before:newest.id}).map(row=>row.id),[first.id]);
  assert.throws(()=>store.list(another,0,false,{before:newest.id}),{status:404});
  assert.deepEqual(store.requestSummary(subject,false,1),{counts:{requested:2,approved:0,denied:0,completed:0},open_at_least_days:1,open_aged:1});
  assert.throws(()=>store.requestSummary(another,true,1),{status:403});
  assert.deepEqual(store.actions(subject,first.id).actions,[]);
  assert.deepEqual(store.actions(manager,first.id).actions,["approve","deny"]);
  store.decide(manager,first.id,{expected_version:1,decision:"approve"});
  assert.deepEqual(store.actions(subject,first.id).actions,["export"]);
  assert.deepEqual(store.actions(manager,first.id).actions,[]);
});

test("retention previews declare evidence beyond the signed 100-row batch",t=>{
  const {store,advance}=fixture(t);
  store.updatePolicy(manager,{...config,expected_version:0});
  for(let actorId=20;actorId<=120;actorId++){
    const {request}=store.request({id:actorId},"export");
    store.decide(manager,request.id,{expected_version:1,decision:"deny",reason:"outside_scope"});
  }
  advance(31);
  const report=store.retention(manager,{expected_policy:1});
  assert.equal(report.counts.requests,100);
  assert.equal(report.more_available.requests,true);
  store.retention(manager,{expected_policy:1,apply:true,signature:report.signature});
  assert.equal(store.retention(manager,{expected_policy:1}).counts.requests,1);
});

test("export truncation reports omitted owned records, including at the exact caps", t => {
  const { store, advance } = fixture(t);
  const policy = store.updatePolicy(manager, { ...config, expected_version: 0 });
  const consent = (expected_revision, grants = []) => store.recordConsent(subject,
    { expected_policy: policy.version, expected_revision, grants }).revision;
  let revision = 0;
  for (let index = 0; index < 2000; index += 1) revision = consent(revision, index % 2 ? [] : ["usage"]);
  const denyRequest = () => {
    const { request } = store.request(subject, "deletion");
    store.decide(manager, request.id, { expected_version: 1, decision: "deny", reason: "outside_scope" });
  };
  for (let index = 0; index < 999; index += 1) denyRequest();
  advance(1);
  const { request } = store.request(subject, "export");
  store.decide(manager, request.id, { expected_version: 1, decision: "approve" });
  const complete = store.export(subject, request.id);
  assert.equal(complete.consents.length, 2000);
  assert.equal(complete.requests.length, 1000);
  assert.equal(complete.requests[0].state, "completed");
  assert.equal(complete.truncated, false);
  revision = consent(revision, ["usage"]);
  const consentOverflow = store.export(subject, request.id);
  assert.equal(consentOverflow.consents.length, 2000);
  assert.equal(consentOverflow.consents[0].revision, revision);
  assert.equal(consentOverflow.truncated, true);
});

test("export reports requests beyond the request cap even without consent rows", t => {
  const { store } = fixture(t);
  for (let index = 0; index < 1000; index += 1) {
    const { request } = store.request(subject, "deletion");
    store.decide(manager, request.id, { expected_version: 1, decision: "deny", reason: "outside_scope" });
  }
  const { request } = store.request(subject, "export");
  store.decide(manager, request.id, { expected_version: 1, decision: "approve" });
  const data = store.export(subject, request.id);
  assert.equal(data.requests.length, 1000);
  assert.equal(data.consents.length, 0);
  assert.equal(data.truncated, true);
});


test("missing consent grants cannot be persisted as null purposes", t => {
  const { store } = fixture(t);
  const policy = store.updatePolicy(manager, { ...config, expected_version: 0 });
  assert.throws(() => store.recordConsent(subject,
    { expected_policy: policy.version, expected_revision: 0, grants: Array(1) }), { status: 400 });
  assert.deepEqual(store.currentConsent(subject), { policy: policy.version, revision: 0, effective: [] });
});

test("operator receipts remain distinct from local erasure and expire with the request", t => {
  let time = Date.UTC(2026, 11, 9);
  const store = openPrivacy({path:":memory:", retentionSecret:randomBytes(32).toString("hex"),stores:["crm","media"],now:()=>time});
  t.after(()=>store.close());
  store.updatePolicy(manager,{...config,expected_version:0});
  const {id} = store.request(subject,"deletion").request;
  const receipt = {store:"crm",digest:"a".repeat(64),expected_version:3};
  assert.throws(()=>store.recordReceipt(manager,id,receipt),{status:409});
  store.decide(manager,id,{expected_version:1,decision:"approve"});
  store.erase(manager,id,{expected_version:2,apply:true});
  assert.throws(()=>store.coverage(another,id),{status:403});
  assert.throws(()=>store.recordReceipt(auditor,id,receipt),{status:403});
  assert.equal(store.recordReceipt(manager,id,receipt).reused,false);
  assert.equal(store.recordReceipt(manager,id,receipt).reused,true);
  assert.throws(()=>store.recordReceipt(manager,id,{...receipt,digest:"b".repeat(64)}),{status:409});
  assert.equal(store.coverage(auditor,id).external_state,"pending");
  time += 31*DAY;
  const old=store.retention(manager,{expected_policy:1,apply:false});
  store.recordReceipt(manager,id,{...receipt,store:"media"});
  assert.equal(store.coverage(manager,id).external_state,"receipts_recorded");
  assert.throws(()=>store.retention(manager,{expected_policy:1,apply:true,signature:old.signature}),{status:409});
  const plan=store.retention(manager,{expected_policy:1,apply:false});
  store.retention(manager,{expected_policy:1,apply:true,signature:plan.signature});
  assert.throws(()=>store.coverage(manager,id),{status:404});
});

test("external erasure binds the reviewed subject and store and checks independent readback before recording", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { createPrivacyServer } = await import("../src/server.mjs");
  async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
  }
  const token = "cms_session_" + "a".repeat(64);
  const secret = () => randomBytes(32).toString("hex");
  const erasureBearer = secret();
  const cmsOrigin = await listen(createServer((req, res) => {
    const actor = req.headers["x-cms-session"] === token ? manager : subject;
    const data = req.url === "/v1/auth/me" ? { authenticated: true, user: { ...actor, status: "active" } }
      : { plugins: [{ status: "active", manifest: { key: "privacy_manager" } }] };
    res.end(JSON.stringify({ ok: true, data }));
  }));
  let plan, wrong = true, calls = 0;
  const erasureOrigin = await listen(createServer(async (req, res) => {
    calls++;
    assert.equal(req.headers.authorization, "Bearer " + erasureBearer);
    assert.equal(req.headers["x-cms-session"], undefined);
    if (req.method === "PUT") {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (plan) assert.deepEqual(JSON.parse(body), plan);
      plan = JSON.parse(body);
      assert.equal(req.headers["idempotency-key"], plan.request_id + ":crm");
      assert.equal(plan.subject, subject.id);
      assert.ok(plan.through_ms > 0);
      return res.end("{}");
    }
    assert.equal(req.url, "/v1/erasures/" + plan.request_id + "%3Acrm");
    res.end(JSON.stringify({ ...plan, subject: wrong ? 99 : plan.subject, digest: "d".repeat(64), state: "erased" }));
  }));
  const base = await listen(createPrivacyServer({ cmsOrigin, erasureOrigin, erasureBearer,
    databasePath: ":memory:", retentionSecret: secret(), statusBearer: secret(), stores: ["crm"] }));
  async function call(path, input, status = 200, asSubject = false) {
    const res = await fetch(base + "/v1/" + path, { method: "POST", headers: {
      authorization: "Bearer " + (asSubject ? "cms_session_" + "b".repeat(64) : token),
      "content-type": "application/json" }, body: JSON.stringify(input) });
    const value = await res.json();
    assert.equal(res.status, status, JSON.stringify(value));
    return value;
  }
  await call("policy", { ...config, expected_version: 0 }, 201);
  const path = "requests/" + (await call("requests", {kind:"deletion"}, 201, true)).request.id;
  const endpoint = path + "/erase-external";
  const input = { store: "crm", expected_version: 3, apply: true };
  await call(endpoint, input, 409);
  await call(path + "/decision", { expected_version: 1, decision: "approve" });
  await call(path + "/erase", { expected_version: 2, apply: true });
  await call(endpoint, input, 403, true);
  await call(endpoint, { ...input, store: "missing" }, 404);
  await call(endpoint, { ...input, apply: false }, 400);
  assert.equal(calls, 0);
  await call(endpoint, input, 502);
  wrong = false;
  assert.equal((await call(endpoint, input)).reused, false);
  assert.equal((await call(endpoint, input)).reused, true);
  assert.equal(calls, 4);
});
