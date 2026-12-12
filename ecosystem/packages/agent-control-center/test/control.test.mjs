import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentControlServer } from "../src/server.mjs";
import { registry } from "../src/contracts.mjs";

const fixtureSource = JSON.parse(await readFile(new URL("../fixtures/registry.json", import.meta.url), "utf8"));
const operator = "cms_session_" + "a".repeat(64), reviewer = "cms_session_" + "b".repeat(64), stranger = "cms_session_" + "c".repeat(64);
const dispatchId = "run-1796833308445-3112", ledgerId = "2026-12-09-codex-editorial-review-001";
const redacted = "raw-content-must-never-leave-the-evidence-store";
async function fixture(t, { label = fixtureSource.assignments[0].label } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "p50-fixture-"));
  const dispatchRoot = join(folder, "dispatch"), runledgerRoot = join(folder, "ledger");
  await mkdir(join(dispatchRoot, dispatchId), { recursive: true });
  await mkdir(join(runledgerRoot, "runs"), { recursive: true });
  const files = {
    dispatch: join(dispatchRoot, dispatchId, "state.json"),
    ledger: join(runledgerRoot, "runs", ledgerId + ".json"),
  };
  await writeFile(files.dispatch, JSON.stringify({ run_id: dispatchId, schema_name: "dispatch-run-state", schema_version: 2,
    artifact_contract_version: 1, updated_at: "2026-12-09 11:32:00", workflow_id: "editorial-review", status: "completed",
    input: { prompt: redacted }, output_root: "/private/fixtures", revision: 4 }));
  await writeFile(files.ledger, JSON.stringify({ id: ledgerId, status: "pass", updated_at: "2026-12-09T11:32:00Z",
    prompt_file: "/secret", notes: [redacted], commands: [redacted], correlation: { dispatch_run_id: dispatchId } }));
  const data = structuredClone(fixtureSource);
  Object.assign(data.assignments[0], { label, operators: [1, 2], dispatch: [dispatchId], runledger: [ledgerId],
    approvals: [{ ability: "seo/update-entry", invocation_id: "cms-reviewed-invocation-001", review: "Reviewed fixture SEO metadata." }] });
  const statusBearer = randomBytes(32).toString("hex");
  const requests = [];
  let approved = false, active = true, catalogDown = false;
  const safeOrigin = "https://agents.example.test";
  const app = createAgentControlServer({
    cmsOrigin: "https://cms.example.test", siteUrl: safeOrigin, registrySource: data, statusBearer, dispatchRoot, runledgerRoot,
    now:()=>Date.parse("2026-12-10T12:00:00Z"),
    cmsFetch: async (address, options) => {
      const url = new URL(address);
      assert.equal(url.origin, "https://cms.example.test");
      assert.equal(options.redirect, "error");
      requests.push([url.pathname, options]);
      const session = options.headers["x-cms-session"];
      const actor = [operator, reviewer, stranger].indexOf(session) + 1;
      if (url.pathname === "/v1/auth/me" && actor) return Response.json({ ok: true, data: {
        authenticated: true, user: { id: actor, status: "active", permissions: actor === 1 ? ["admin.*"] : ["admin.plugins"] },
      } });
      if (url.pathname === "/v1/extensions/catalog") {
        assert.equal(session, undefined);
        if (catalogDown) return new Response(null, { status: 503 });
        return Response.json({ ok: true, data: { plugins: active ? [{ status: "active", manifest: { key: "agent_control_center" } }] : [] } });
      }
      if (url.pathname === "/v1/abilities/seo/update-entry/approvals") {
        assert.equal(session, operator);
        assert.deepEqual(JSON.parse(options.body), { invocation_id: "cms-reviewed-invocation-001" });
        if (approved) return new Response(null, { status: 409 });
        approved = true;
        return Response.json({ ok: true, data: {
          invocation_id: "cms-reviewed-invocation-001", approval_id: "approval-" + "a".repeat(32), expires_at_ms: 1796833000000,
        } });
      }
      if (url.pathname === "/v1/abilities/plugin-automation/automation-summary/run") {
        assert.deepEqual(JSON.parse(options.body), { input: {} });
        return Response.json({ ok: true, data: { ability: "plugin-automation/automation-summary",
          result: { queued: 1, pending_approval: 2, completed: 3, failed: 4 }, receipt: {
            ability_id: "kujo.plugin.automation.automation.summary", receipt_id: "receipt-example", status: "succeeded", result: redacted,
          } } });
      }
      if (url.pathname.startsWith("/v1/abilities/")) {
        const name = url.pathname.slice("/v1/abilities/".length);
        return Response.json({ ok: true, data: {
          name, definition: { schema: "kujo.ability/v1", version: "1.0.0", id: "kujo.cms." + name.replace("/", ".") },
          definition_digest: "sha256:" + "a".repeat(64), enabled: true,
          annotations: { requires_confirmation: name === "seo/update-entry" },
        } });
      }
      return new Response(null, { status: 401 });
    },
  });
  const socketPath = join(folder, "control.sock");
  app.listen(socketPath);
  await once(app, "listening");
  t.after(async () => { await new Promise((done) => app.close(done)); await rm(folder, { recursive: true, force: true }); });

  async function api(path, { bearer = operator, body, headers = {}, expected = 200 } = {}) {
    const response = await new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : undefined;
      const client = httpRequest({ socketPath, path, method: body ? "POST" : "GET", headers: {
        ...(bearer && { authorization: "Bearer " + bearer }),
        ...(payload && { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }), ...headers,
      } }, async (message) => {
        try {
          const bytes = [];
          for await (const chunk of message) bytes.push(chunk);
          resolve({ status: message.statusCode, type: message.headers["content-type"], text: Buffer.concat(bytes).toString("utf8") });
        } catch (error) { reject(error); }
      });
      client.once("error", reject);
      client.setTimeout(5000, () => client.destroy(new Error("Control fixture request timed out for " + path)));
      client.end(payload);
    });
    const result = response.type.includes("json") ? JSON.parse(response.text) : response.text;
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  return { api, files, folder, statusBearer, requests, safeOrigin,
    deactivate: () => { active = false; }, reactivate: () => { active = true; }, makeCatalogUnavailable: () => { catalogDown = true; } };
}
const scope = "/v1/admin/assignments/editorial-review";

test("registrations allow original capabilities only and reject arbitrary approval and artifact paths", () => {
  assert.equal(registry(fixtureSource).assignments.size, 1);
  const modify = (details) => ({ ...fixtureSource, assignments: [{ ...fixtureSource.assignments[0], ...details }] });
  assert.throws(() => registry(modify({ runledger: ["../../outside"] })), /Invalid scoped assignment/);
  assert.throws(() => registry(modify({ capabilities: ["content/publish"] })), /Invalid scoped assignment/);
  assert.throws(() => registry(modify({ approvals: [{ ability: "content/publish", invocation_id: "invalid-run", review: "Denied" }] })), /Invalid approval reference/);
});

test("scope and CMS permission guard projections, reject symlinks, and omit raw artifact internals", async (t) => {
  const f = await fixture(t, { label: "Éditorial review" });
  assert.match(await f.api("/", { bearer: null }), /Agent Control Center/);
  await f.api(scope, { bearer: f.statusBearer, expected: 401 });
  await f.api(scope, { bearer: stranger, expected: 404 });
  await f.api(scope, { headers: { origin: "https://unrelated.test" }, expected: 403 });
  assert.deepEqual(await f.api("/v1/status", { bearer: f.statusBearer }), { agents: 1, assignments: 1, evidence_references: 2 });
  const match = await f.api("/v1/admin/assignments?q=" + encodeURIComponent("E\u0301DITORIAL"), { bearer: reviewer });
  assert.equal(match.assignments.length, 1);
  assert.equal((await f.api("/v1/admin/assignments?q=" + encodeURIComponent("E\u0301DITORIAL"), { bearer: stranger })).assignments.length, 0);
  const detail = await f.api(scope, { bearer: reviewer });
  assert.equal(detail.may_approve, false);
  assert.equal(detail.capabilities.length, 2);
  const evidence = await f.api(scope + "/evidence");
  assert.equal(evidence.items[0].status, "completed");
  assert.equal(evidence.items[1].dispatch_run_id, dispatchId);
  assert.match(evidence.items[1].sha256, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(evidence).includes(redacted));
  const ready = await f.api(scope + "/readiness", {bearer:reviewer});
  assert.equal(ready.may_approve,false);
  assert.equal(ready.capabilities.enabled,2);
  assert.deepEqual(ready.evidence,{configured:2,readable:2});
  await f.api(scope + "/readiness", {bearer:stranger,expected:404});
  const outside = join(f.folder, "outside.json");
  await writeFile(outside, await readFile(f.files.ledger));
  await rm(f.files.ledger);
  await symlink(outside, f.files.ledger);
  assert.equal((await f.api(scope + "/evidence")).items[1].status, "unavailable");
  assert.equal((await f.api(scope + "/readiness")).evidence.readable,1);
});

test("filters exact assigned work and pages evidence with scoped review diagnostics",async t=>{
  const f=await fixture(t);
  const list="/v1/admin/assignments";
  const {assignments}=await f.api(list+"?agent="+fixtureSource.agents[0].key+"&entry_id="+fixtureSource.assignments[0].entry_id);
  assert.equal(assignments.length,1);
  assert.deepEqual((await f.api(list+"?entry_id=990", {bearer:stranger})).assignments,[]);
  assert.deepEqual((await f.api(list+"?agent=no-match")).assignments,[]);
  assert.deepEqual((await f.api(list+"?entry_id=990")).assignments,[]);
  assert.deepEqual((await f.api(list+"?q=no-match")).assignments,[]);
  assert.equal((await f.api(list+"?q="+encodeURIComponent(fixtureSource.assignments[0].label))).assignments.length,1);
  await f.api(list+"?entry_id=0",{expected:400});
  const ledger=await f.api(scope+"/evidence?source=runledger");
  assert.deepEqual(ledger.items.map(row=>[row.source,row.dispatch_run_id]),[["runledger",dispatchId]]);
  const first=await f.api(scope+"/evidence?limit=1");
  assert.equal(first.next_offset,1);
  assert.equal((await f.api(scope+"/evidence?limit=1&offset=1")).items[0].id,ledgerId);
  const ready=await f.api(scope+"/readiness?max_age_hours=12");
  assert.deepEqual(ready.freshness,{max_age_hours:12,fresh:0,stale:1,unknown:1});
  assert.deepEqual(ready.eligible_approval_abilities,["seo/update-entry"]);
  assert.deepEqual((await f.api(scope+"/readiness",{bearer:reviewer})).eligible_approval_abilities,[]);
});

test("approvals delegate exact reviewed request to CMS, and Automation returns a projected native receipt", async (t) => {
  const f = await fixture(t);
  const body = { invocation_id: "cms-reviewed-invocation-001", decision: "approve" };
  await f.api(scope + "/approvals", { body, bearer: reviewer, expected: 403 });
  await f.api(scope + "/approvals", { body: { ...body, invocation_id: "other-invocation-001" }, expected: 404 });
  await f.api(scope + "/approvals", { body: { ...body, input: { entry_id: 1 } }, expected: 400 });
  const approval = await f.api(scope + "/approvals", { body, expected: 201, headers: { origin: f.safeOrigin } });
  assert.match(approval.approval_id, /^approval-/);
  await f.api(scope + "/approvals", { body, expected: 409 });
  const automation = await f.api(scope + "/automation");
  assert.equal(automation.counts.pending_approval, 2);
  assert.equal(automation.receipt.id, "receipt-example");
  assert.ok(!JSON.stringify(automation).includes(redacted));
  assert.equal(f.requests.filter(([path]) => path === "/v1/abilities/seo/update-entry/run").length, 0);
});

test("operator visibility and pending approval pause with the native extension catalog", async (t) => {
  const f = await fixture(t);
  const body = { invocation_id: "cms-reviewed-invocation-001", decision: "approve" };
  const approvalRoute = scope + "/approvals";
  f.deactivate();
  await f.api(scope + "/evidence", { expected: 404 });
  await f.api(approvalRoute, { body, expected: 404 });
  assert.deepEqual(await f.api("/health", { bearer: null }), { ready: true });
  f.reactivate();
  assert.equal((await f.api(scope + "/evidence")).items.length, 2);
  f.makeCatalogUnavailable();
  await f.api(approvalRoute, { body, expected: 503 });
  assert.equal(f.requests.filter(([path]) => path === "/v1/abilities/seo/update-entry/approvals").length, 0);
});
