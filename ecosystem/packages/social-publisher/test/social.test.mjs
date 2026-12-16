import { socialService } from "../src/service.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSocialPublisher } from "../src/server.mjs";

const token = "fixture_provider_access_only";
const session = (letter) => "cms_session_" + letter.repeat(64);
const author = session("a"), reviewer = session("b"), other = session("c");

async function fixture(t, initiallyEnabled = true) {
  const dir = await mkdtemp(join(tmpdir(), "kujo-p17-social-"));
  let now = Date.now(), mode = "normal", publisher, appOrigin, enabled = initiallyEnabled;
  const posted = [], receipts = new Map();
  let account = "localfixture";
  let activation = "active";
  let deactivateOnCredentialCheck = false;
  const protector = randomBytes(32).toString("hex");
  function respond(res, status, value) {
    return res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  }
  const provider = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, "Bearer " + token);
      if (req.url === "/api/v1/accounts/verify_credentials") {
        if (deactivateOnCredentialCheck) {
          activation = "inactive";
          deactivateOnCredentialCheck = false;
        }
        return respond(res, 200, { id: "120", username: account, acct: account });
      }
      if (req.url === "/api/v1/statuses" && req.method === "POST") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.deepEqual(Object.keys(body), ["status", "spoiler_text", "visibility"]);
        assert.match(req.headers["idempotency-key"], /^kujo-social-[0-9a-f-]{36}-r[0-9]+$/);
        posted.push({ key: req.headers["idempotency-key"], body });
        if (mode === "rate") return respond(res, 429, { error: "fixture rate limit" });
        const id = String(1000 + receipts.size);
        const receipt = { id, account: { id: "120" }, visibility: body.visibility,
          url: providerOrigin + "/@localfixture/" + id, created_at: new Date(now).toISOString() };
        receipts.set(id, { receipt, body });
        if (mode === "lost") return res.destroy();
        return respond(res, 200, receipt);
      }
      const match = /^\/api\/v1\/statuses\/([0-9]+)(\/source)?$/.exec(req.url);
      const stored = match && receipts.get(match[1]);
      if (!stored) return respond(res, 404, { error: "unknown fixture status" });
      return respond(res, 200, match[2] ? { id: match[1], text: stored.body.status, spoiler_text: stored.body.spoiler_text } : stored.receipt);
    } catch { return respond(res, 500, { error: "provider fixture did not recognize the operation" }); }
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const providerOrigin = "http://127.0.0.1:" + provider.address().port;
  t.after(async () => {
    await publisher?.close();
    await new Promise((done) => provider.close(done));
    await rm(dir, { recursive: true, force: true });
  });
  async function start() {
    publisher = createSocialPublisher({
      cmsOrigin: "http://127.0.0.1:4200", statusBearer: protector, enableDelivery: enabled, autoProcess: false,
      providerConfig: { baseUrl: providerOrigin, token, accountId: "120", account: "localfixture", fixture: true },
      now: () => now,
      databasePath: join(dir, "social.sqlite"),
      cmsFetch: async (url, options) => {
        if (url === "http://127.0.0.1:4200/v1/extensions/catalog") {
          assert.deepEqual(options.headers, { accept: "application/json" });
          if (activation === "unavailable") return new Response(null, { status: 503 });
          if (activation === "malformed") return Response.json({ ok: true, data: {} });
          return Response.json({ ok: true, data: { plugins: [{ status: activation, manifest: { key: "social_publisher" } }] } });
        }
        assert.equal(url, "http://127.0.0.1:4200/v1/auth/me");
        const identity = options.headers["x-cms-session"];
        if (![author, reviewer, other].includes(identity)) return new Response(null, { status: 401 });
        return Response.json({ ok: true, data: { authenticated: true, user: {
          status: "active", id: [author, reviewer, other].indexOf(identity) + 1,
          permissions: identity === reviewer ? ["social.approve"] : identity === other ? ["social.edit"] : ["social.edit", "social.approve"],
        } } });
      },
    });
    publisher.server.listen(0, "127.0.0.1");
    await once(publisher.server, "listening");
    appOrigin = "http://127.0.0.1:" + publisher.server.address().port;
  }
  async function call(path, { actor = author, headers = {}, body, method = body ? "POST" : "GET", expected = 200 } = {}) {
    const response = await fetch(appOrigin + path, {
      method, signal: AbortSignal.timeout(7000), headers: { ...headers,
        ...(body && { "content-type": "application/json" }), ...(actor && { authorization: "Bearer " + actor }),
      }, body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  await start();
  const future = () => new Date(now + 60_000).toISOString();
  const newDraft = (changes = {}) => ({ request_id: randomUUID(), text: "Fictional sandbox social copy.",
    warning: "", visibility: "unlisted", deliver_at: future(), ...changes });
  return {
    call, future, newDraft, posted, receipts, protector,
    advance: (ms) => { now += ms; }, mode: (value) => { mode = value; }, account: (value) => { account = value; },
    activation: (value) => { activation = value; },
    deactivateOnCredentialCheck: () => { deactivateOnCredentialCheck = true; },
    restart: async (newEnabled = enabled) => { await publisher.close(); enabled = newEnabled; await start(); },
  };
}

const route = "/v1/admin/posts";
const approved = { expected_revision: 1, decision: "approve" };
const process = (f, expected = 200) => f.call("/v1/admin/process", { actor: reviewer, body: {}, expected });

test("private draft preview requires separate approval, binds reviewed version and respects the schedule", async (t) => {
  const f = await fixture(t);
  const input = f.newDraft();
  const path = route + "/" + input.request_id;
  await f.call(route, { body: input, actor: null, expected: 401 });
  await f.call(route, { body: input, actor: reviewer, expected: 403 });
  await f.call(route, { body: { ...input, target_url: "https://outside.example" }, expected: 400 });
  const created = await f.call(route, { body: input, expected: 201 });
  assert.equal(created.preview.destination.simulated, true);
  assert.equal(created.preview.text, input.text);
  assert.equal((await f.call(route, { body: input })).id, created.id);
  await f.call(path, { actor: other, expected: 404 });
  const edited = await f.call(path, { method: "PATCH", body: {
    expected_revision: 1, text: "Reviewed sandbox copy.", warning: "Fixture", visibility: "private", deliver_at: input.deliver_at,
  } });
  assert.equal(edited.revision, 2);
  await f.call(path + "/approve", { body: { ...approved, expected_revision: 2 }, expected: 403 });
  await f.call(path + "/approve", { actor: reviewer, body: approved, expected: 409 });
  const approval = await f.call(path + "/approve", { actor: reviewer, body: { ...approved, expected_revision: 2 } });
  assert.equal(approval.approver, 2);
  assert.equal((await process(f)).processed, null);
  assert.equal(f.posted.length, 0);
  const canceled = f.newDraft();
  await f.call(route, { body: canceled, expected: 201 });
  const canceledPath = route + "/" + canceled.request_id;
  await f.call(canceledPath + "/approve", { actor: reviewer, body: approved });
  assert.equal((await f.call(canceledPath + "/cancel", { body: { expected_revision: 1 } })).state, "canceled");
  const canceledList = route + "?state=canceled";
  assert.deepEqual((await f.call(route + "?visibility=private", { actor: reviewer })).items.map(item => item.id), [input.request_id]);
  const window = new URLSearchParams({ from: input.deliver_at, order: "scheduled" });
  assert.equal((await f.call(route + "?" + window, { actor: reviewer })).items.length, 2);
  window.delete("from");
  window.set("before", input.deliver_at);
  assert.equal((await f.call(route + "?" + window, { actor: reviewer })).items.length, 0);
  assert.equal((await f.call(route)).next_offset, null);
  await f.call(route + "?order=unknown", { expected: 400 });
  assert.deepEqual((await f.call(canceledList, { actor: reviewer })).items.map(item => item.id), [canceled.request_id]);
  assert.deepEqual((await f.call(canceledList, { actor: other })).items, []);
  await f.call(route + "?state=canceled&state=draft", { expected: 400 });
  f.advance(60_001);
  await f.restart();
  const delivered = (await process(f)).processed;
  assert.equal(delivered.state, "delivered");
  assert.equal(delivered.receipt.id, "1000");
  const verify = route + "/" + input.request_id + "/verify";
  const body = { expected_revision: 2 };
  await f.call(verify, { actor: other, body, expected: 403 });
  await f.call(verify, { actor: reviewer, body: { expected_revision: 1 }, expected: 409 });
  assert.equal((await f.call(verify, { actor: reviewer, body })).verified, true);
  f.receipts.get("1000").body = { ...f.receipts.get("1000").body, status: "Changed remotely." };
  await f.call(verify, { actor: reviewer, body, expected: 409 });
  assert.deepEqual(f.posted[0].body, { status: "Reviewed sandbox copy.", spoiler_text: "Fixture", visibility: "private" });
  assert.equal((await process(f)).processed, null);
  assert.equal(f.posted.length, 1);
  assert.equal((await f.call("/v1/status", { actor: f.protector })).delivered, 1);
});

test("delivery flag and fixed provider account gate delivery, with safe retries and stable status keys", async (t) => {
  const f = await fixture(t, false);
  const input = f.newDraft();
  const path = route + "/" + input.request_id;
  await f.call(route, { body: input, expected: 201 });
  await f.call(path + "/approve", { actor: reviewer, body: approved });
  f.advance(60_001);
  await process(f, 409);
  assert.equal(f.posted.length, 0);
  await f.restart(true);
  f.mode("rate");
  assert.equal((await process(f)).processed.state, "retry");
  assert.equal((await process(f)).processed, null);
  f.advance(60_001);
  f.mode("normal");
  assert.equal((await process(f)).processed.state, "delivered");
  assert.equal(f.posted[0].key, f.posted[1].key);
  const mismatch = f.newDraft();
  await f.call(route, { body: mismatch, expected: 201 });
  await f.call(route + "/" + mismatch.request_id + "/approve", { actor: reviewer, body: approved });
  f.advance(60_001);
  f.account("differentfixture");
  assert.equal((await process(f)).processed.state, "failed");
  assert.equal(f.posted.length, 2);
});

test("lost POST responses are never resubmitted and native source reconciliation verifies the approved post", async (t) => {
  const f = await fixture(t);
  const input = f.newDraft();
  const path = route + "/" + input.request_id;
  await f.call(route, { body: input, expected: 201 });
  await f.call(path + "/approve", { actor: reviewer, body: approved });
  f.advance(60_001);
  f.mode("lost");
  assert.equal((await process(f)).processed.state, "needs_review");
  await f.restart();
  assert.equal((await process(f)).processed, null);
  assert.equal(f.posted.length, 1);
  const payload = { expected_revision: 1, status_id: "1000" };
  await f.call(path + "/reconcile", { actor: reviewer, body: { ...payload, status_id: "https://outside.example" }, expected: 400 });
  f.receipts.get("1000").body = { ...f.receipts.get("1000").body, status: "Wrong copied text." };
  await f.call(path + "/reconcile", { actor: reviewer, body: payload, expected: 409 });
  f.receipts.get("1000").body = { ...f.receipts.get("1000").body, status: input.text };
  assert.equal((await f.call(path + "/reconcile", { actor: reviewer, body: payload })).state, "delivered");
  const history = (await f.call(path)).history;
  assert.equal(history[0].reason, "provider_source_verified");
  assert.equal(history[0].actor, 2);
  assert.equal(f.posted.length, 1);
});

test("delivery fails closed at CMS deactivation, catalog failure, and mid-attempt deactivation", async (t) => {
  const f = await fixture(t);
  const input = f.newDraft();
  const path = route + "/" + input.request_id;
  await f.call(route, { body: input, expected: 201 });
  await f.call(path + "/approve", { actor: reviewer, body: approved });
  f.advance(60_001);

  for (const [state, code] of [["inactive", 409], ["unavailable", 503], ["malformed", 503]]) {
    f.activation(state);
    await process(f, code);
    assert.equal(f.posted.length, 0);
  }
  f.activation("active");
  f.deactivateOnCredentialCheck();
  await process(f, 409);
  const paused = await f.call(path);
  assert.equal(paused.state, "approved");
  assert.equal(paused.attempts, 0);
  assert.equal(paused.history[0].reason, "cms_delivery_paused");
  assert.equal(f.posted.length, 0);

  f.activation("active");
  assert.equal((await process(f)).processed.state, "delivered");
  assert.equal(f.posted.length, 1);
});

test("the scheduled queue orders by delivery and paginates only authorized rows", async t => {
  const f = await fixture(t);
  const now = Date.parse(f.future());
  const first = f.newDraft({ deliver_at: new Date(now + 5000).toISOString() });
  await f.call(route, { body: first, expected: 201 });
  const second = f.newDraft({ deliver_at: new Date(now + 2000).toISOString() });
  await f.call(route, { body: second, expected: 201 });
  const foreign = f.newDraft({ deliver_at: new Date(now + 1000).toISOString() });
  await f.call(route, { body: foreign, actor: other, expected: 201 });
  for (let i = 0; i < 24; i++) {
    await f.call(route, { body: f.newDraft({ deliver_at: new Date(now + 10000 + i).toISOString() }), expected: 201 });
  }
  const page = await f.call(route + "?order=scheduled", { actor: reviewer });
  assert.deepEqual(page.items.slice(0, 3).map(row => row.id), [foreign.request_id, second.request_id, first.request_id]);
  assert.equal(page.next_offset, 25);
  await f.call(route + "?offset=0x19", { actor: reviewer, expected: 400 });
  assert.equal((await f.call(route + "?order=scheduled&offset=" + page.next_offset, { actor: reviewer })).items.length, 2);
  assert.deepEqual((await f.call(route + "?order=scheduled", { actor: other })).items.map(row => row.id), [foreign.request_id]);
  assert.equal(f.posted.length, 0);
});

test("a previously saved draft remains replayable after its scheduling window closes", async t => {
  const app = await fixture(t);
  const input = app.newDraft();
  const accepted = await app.call(route, { body: input, expected: 201 });
  app.advance(180_000);
  assert.equal((await app.call(route, { body: input, expected: 200 })).id, accepted.id);
  await app.call(route, { body: { ...input, request_id: randomUUID() }, expected: 400 });
  await app.call(route, { body: { ...input, text: "Changed payload" }, expected: 409 });
});


test("a local write failure is surfaced separately from the provider send outcome", async () => {
  const claimed = { id: "fixture", destination: "fixture-destination", attempts: 1 };
  const outcomes = [];
  const service = socialService({
    enabled: true, assertActive: async () => {}, now: () => 0,
    provider: { digest: "fixture-destination", deliver: async () => ({ id: "verified-provider-1" }) },
    store: { claim: () => claimed, finish(_row, state) {
      outcomes.push(state);
      throw new Error("Fixture result store unavailable.");
    } },
  });
  await assert.rejects(service.process(), /result store unavailable/u);
  assert.deepEqual(outcomes, ["delivered"]);
});
