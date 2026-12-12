import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAutomationServer } from "../src/server.mjs";
import { automationService } from "../src/service.mjs";
import { dispatchRunner } from "../src/dispatch.mjs";

const source = JSON.parse(await readFile(new URL("../fixtures/rules.json", import.meta.url), "utf8"));
const secret = () => randomBytes(32).toString("hex");

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "kujo-automation-"));
  const bodyDigest = (raw, key) => createHash("sha256").update(raw + "." + key).digest("hex");
  const hookSecret = secret(), statusBearer = secret(), cmsBearer = secret();
  const operator = "cms_session_" + secret(), nonoperator = "cms_session_" + secret();
  const entry = { id: 1, content_type_key: "post", slug: "fixture-draft", status: "draft",
    title: "Editorial fixture", excerpt: "", meta_json: "{}", terms: [],
    updated_at: "1" };
  let now = Date.now();
  let failed = false, ambiguousWrite = false, writes = 0;
  let app, origin;
  const options = {
    cmsOrigin: "http://127.0.0.1:4200", cmsBearer, statusBearer, hookSecret, ruleSource: source,
    databasePath: join(dir, "automation.sqlite"), autoProcess: false, now: () => now,
    fetchImpl: async (url, req) => {
      const target = new URL(url);
      assert.equal(target.origin, "http://127.0.0.1:4200");
      if (target.pathname === "/v1/auth/me") {
        return Response.json({ ok: true, data: { authenticated: true, user: {
          id: 7, status: "active", permissions: req.headers["x-cms-session"] === operator ? ["admin.plugins"] : [],
        } } });
      }
      assert.equal(req.headers.authorization, "Bearer " + cmsBearer);
      if (target.pathname === "/v1/extensions/catalog") {
        return Response.json({ ok: true, data: { plugins: [{ status: "active", manifest: { key: "automation" } }] } });
      }
      if (failed) return new Response(null, { status: 503 });
      if (target.pathname === "/v1/extensions/contracts") {
        return Response.json({ ok: true, data: { content_workflow: { compose_entry_guard: "sha256/v1" } } });
      }
      if (target.pathname === "/v1/entries/1") return Response.json({ ok: true, data: entry });
      assert.equal(target.pathname, "/v1/entries/1/compose");
      const write = JSON.parse(req.body);
      assert.deepEqual(Object.keys(write.entry), ["meta"]);
      assert.equal(req.method, "PATCH");
      assert.equal(write.expected_updated_at, entry.updated_at);
      assert.match(write.expected_entry_sha256, /^[a-f0-9]{64}$/u);
      entry.meta_json = write.entry.meta;
      entry.updated_at = String(Number(entry.updated_at) + 1);
      writes += 1;
      if (ambiguousWrite) return new Response(null, { status: 503 });
      return Response.json({ ok: true, data: { entry, terms: entry.terms } });
    },
  };
  async function start() {
    app = createAutomationServer(options);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    origin = "http://127.0.0.1:" + app.server.address().port;
  }
  async function api(path, { bearer = operator, body, headers = {}, expected = 200 } = {}) {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(5000),
      headers: { ...(bearer && { authorization: "Bearer " + bearer }), ...(body !== undefined && { "content-type": "application/json" }), ...headers },
      body: typeof body === "string" || body === undefined ? body : JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  function event({ trigger = "created", id = "0123456789abcdef01234567", data = {}, occurred = Math.floor(now / 1000) } = {}) {
    const raw = JSON.stringify({ event_id: id, event_type: "entry." + trigger, occurred_at: String(occurred), resource: "entry",
      action: trigger, data: { entry_id: entry.id, content_type_key: entry.content_type_key, slug: entry.slug, status: entry.status, ...data },
    });
    return { bearer: null, body: raw, headers: {
      "x-cms-webhook-id": id, "x-cms-webhook-event": "entry." + trigger,
      "x-cms-webhook-signature": "sha256=" + bodyDigest(raw, hookSecret),
    }, expected: 202 };
  }
  t.after(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });
  await start();
  const webhook = (args) => api("/webhooks/cms", args);
  const process = async () => (await api("/v1/admin/process", { body: {} })).processed;
  return {
    options, entry, event, webhook, process, operator, nonoperator, statusBearer, api,
    writes: () => writes, providerError: (value) => { failed = value; },
    loseReceipt: (value) => { ambiguousWrite = value; }, advance: (ms) => { now += ms; },
    restart: async () => { await app.close(); await start(); },
  };
}

test("signed webhook handling rejects source and contract mismatches, deduplicates and bounds rules", async (t) => {
  const f = await fixture(t);
  const event = f.event();
  assert.throws(() => createAutomationServer({ ...f.options, ruleSource: [
    { ...source[0], trigger: "entry.updated" },
  ] }), /draft creation trigger/);
  assert.throws(() => createAutomationServer({ ...f.options, ruleSource: [{ ...source[0], action: "dispatch_review" }] }), /reviewed local runner/);
  await f.webhook({ ...event, headers: {}, expected: 401 });
  await f.webhook({ ...event, body: event.body + " ", expected: 401 });
  await f.webhook({ ...event, headers: { ...event.headers, "x-cms-webhook-event": "entry.published" }, expected: 422 });
  await f.webhook({ ...f.event({ trigger: "deleted" }), expected: 422 });
  await f.webhook({ ...f.event({ occurred: 1 }), expected: 422 });
  const one = await f.webhook(event);
  assert.equal(one.run_ids.length, 1);
  assert.deepEqual(await f.webhook(event), { replay: true, run_ids: one.run_ids });
  await f.webhook({ ...f.event({ data: { slug: "mismatch" } }), expected: 409 });
  await f.api("/v1/admin/runs", { bearer: f.statusBearer, expected: 401 });
  await f.api("/v1/admin/runs", { bearer: f.nonoperator, expected: 403 });
  assert.equal((await f.api("/v1/status", { bearer: f.statusBearer })).queued, 1);
});

test("operators can preview rule matches without scheduling any execution", async t => {
  const f = await fixture(t);
  const path = "/v1/admin/rules/preview";
  const body = { type:"entry.created", content_type:"post", status:"draft" };
  assert.deepEqual(await f.api(path,{body}), { matches: [{ key:source[0].key, action:"propose_review_marker", requires_review:true }] });
  assert.deepEqual(await f.api(path,{ body:{...body,status:"published"} }),{matches:[]});
  await f.api(path,{body, bearer:f.statusBearer, expected:401});
  await f.api(path,{body:{...body,type:"entry.published"},expected:400});
  assert.equal((await f.api("/v1/admin/runs")).items.length,0);
  assert.equal(f.writes(),0);
});

test("operators can explain previews and follow scoped rule and run diagnostics", async t=>{
  const f=await fixture(t);
  assert.deepEqual((await f.api("/v1/admin/rules")).items,source);
  await f.api("/v1/admin/rules",{bearer:f.statusBearer,expected:401});
  const result=await f.api("/v1/admin/rules/preview",{body:{type:"entry.created",content_type:"news",status:"published",explain:true}});
  assert.deepEqual(result.matches,[]);
  assert.deepEqual(result.unmatched[0],{key:source[0].key,reasons:["content_type","status"]});
  const accepted=await f.webhook(f.event());
  const id=accepted.run_ids[0];
  const queued=await f.api("/v1/admin/runs?state=queued&rule="+source[0].key);
  await f.api("/v1/admin/runs?offset=0e0", { expected:400 });
  assert.equal(queued.items[0].id,id);
  assert.ok(queued.items[0].due_at>0);
  assert.deepEqual((await f.api("/v1/admin/runs?state=completed")).items,[]);
  assert.deepEqual((await f.api("/v1/admin/runs?rule=unknown")).items,[]);
  const historyPath="/v1/admin/runs/"+id+"/history";
  const first=await f.api(historyPath);
  assert.deepEqual(first.items.map(row=>row.state),["queued"]);
  await f.process();
  const tail=await f.api(historyPath+"?after="+first.checkpoint);
  assert.deepEqual(tail.items.map(row=>row.state),["running","awaiting_approval"]);
});

test("approval gates writes, recovers a lost receipt once and preserves intervening editorial changes", async (t) => {
  const f = await fixture(t);
  const run = (await f.webhook(f.event())).run_ids[0];
  const path = "/v1/admin/runs/" + run;
  const review = await f.process();
  assert.equal(review.state, "awaiting_approval");
  assert.deepEqual(review.report.issues, ["missing_excerpt", "missing_description"]);
  assert.equal(f.writes(), 0);
  const request = { decision: "approve", expected_version: review.version };
  await f.api(path + "/decision", { bearer: f.nonoperator, body: request, expected: 403 });
  await f.api(path + "/decision", { body: { ...request, expected_version: "other" }, expected: 409 });
  assert.equal((await f.api(path + "/decision", { body: request })).approved_by, 7);
  f.loseReceipt(true);
  assert.equal((await f.process()).state, "approved");
  assert.equal(f.writes(), 1);
  assert.deepEqual(JSON.parse(f.entry.meta_json), { kujo_automation_review: { state: "needs_review", run_id: run } });
  await f.restart();
  f.entry.title = "A human changed the draft before receipt recovery";
  f.advance(5001);
  assert.equal((await f.process()).state, "completed");
  assert.equal(f.writes(), 1);
  const written = await f.api(path);
  assert.ok(written.history.some((event) => event.details === "confirmed_prior_write"));
  const update = f.event({ trigger: "updated", id: "0123456789abcdef98765432" });
  await f.webhook(update);
  assert.equal((await f.process()).state, "completed");
  assert.equal(f.writes(), 1);
  f.entry.updated_at = "3";
  await f.webhook(f.event({ trigger: "updated", id: "0123456789abcdef98765433" }));
  assert.equal((await f.process()).state, "completed");
});

test("bounded retries persist, and changed/rejected proposals do not mutate", async (t) => {
  const f = await fixture(t);
  const { run_ids: [id] } = await f.webhook(f.event());
  f.providerError(true);
  for (const advance of [5001, 30_001, 120_001]) {
    assert.equal((await f.process()).state, "queued");
    assert.equal(await f.process(), null);
    f.advance(advance);
  }
  assert.equal((await f.process()).state, "failed");
  assert.equal(f.writes(), 0);
  assert.equal((await f.api("/v1/admin/runs/" + id)).history.at(-1).details, "retries_exhausted");
  f.providerError(false);
  const rejected = await f.webhook(f.event({ id: "0123456789abcdeffedcba98" }));
  const one = await f.process();
  await f.api("/v1/admin/runs/" + rejected.run_ids[0] + "/decision", { body: { decision: "reject", expected_version: one.version } });
  assert.equal(await f.process(), null);
  const stale = await f.webhook(f.event({ id: "0123456789abcdefabcd0123" }));
  const two = await f.process();
  await f.api("/v1/admin/runs/" + stale.run_ids[0] + "/decision", { body: { decision: "approve", expected_version: two.version } });
  f.entry.title = "Edited under the same CMS timestamp";
  assert.equal((await f.process()).state, "failed");
  assert.equal(f.writes(), 0);
});


test("Dispatch retry reuses bounded evidence and rejects damaged or excessive artifacts", async t => {
  const root = await mkdtemp(join(tmpdir(), "cms-dispatch-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = "00000000-0000-4000-8000-000000000001";
  const runId = "run-123-1";
  const directory = join(root, id, runId);
  await mkdir(directory, { recursive: true });
  const report = join(directory, "report.json");
  const json = JSON.stringify({ schema_name: "dispatch-run-report", run_status: "completed", run_id: runId,
    topic: "CMS review " + id + " missing_excerpt" });
  await writeFile(report, Buffer.concat([Buffer.from(json.slice(0, -1) + ',"extra":"'), Buffer.of(255), Buffer.from('"}')]));
  const review = dispatchRunner({ root, output: root, binary: process.execPath });
  await assert.rejects(review(id, ["missing_excerpt"]), { status: 503 });
  await writeFile(report, json);
  assert.deepEqual(await review(id, ["missing_excerpt"]), { run_id: runId, status: "completed" });
  await Promise.all(Array.from({ length: 30 }, (_, index) => writeFile(join(root, id, `extra-${index}`), "")));
  await assert.rejects(review(id, ["missing_excerpt"]), { status: 503 });
});

test("an Automation store failure after native success stays eligible for lease recovery", async () => {
  const claim = { id: "fixture-run", state: "applying", trigger: "entry.created", action: "propose_review_marker",
    report: "{}", actor: 1, version: "reviewed", entry_id: 5, slug: "guide", content_type: "article" };
  const outcomes = [];
  let writes = 0;
  const service = automationService({
    rules: [], now: () => 0,
    store: { hasDue: () => true, claim: () => claim, finish(_claim, state) {
      outcomes.push(state);
      throw new Error("Fixture result store unavailable.");
    } },
    cms: { active: async () => true,
      entry: async () => ({ status: "draft", version: "reviewed", slug: "guide", type: "article", metadata: {} }),
      markReview: async () => { writes++; return { version: "updated" }; },
    },
  });
  await assert.rejects(service.tick(), /result store unavailable/u);
  assert.equal(writes, 1);
  assert.deepEqual(outcomes, ["completed"]);
});
