import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSocialPublisher } from "../src/server.mjs";

const fixtureOrigin = "http://127.0.0.1:4229";
const cmsOrigin = "http://127.0.0.1:4200";
const account = "kujo-fixture.bsky.social";
const accountId = "did:plc:" + "a".repeat(24);
const appPassword = "fake-only-test-pass";
const jwt = "fixture.fake.application-token";
const cid = "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const collection = "app.bsky.feed.post";
const author = "cms_session_" + "a".repeat(64);
const reviewer = "cms_session_" + "b".repeat(64);
const route = "/v1/admin/posts";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "kujo-social-bluesky-"));
  let now = Date.parse("2026-12-09T18:20:00Z");
  let application;
  let mode = "ready";
  let status = "active";
  const records = new Map();
  const writes = [];
  async function start() {
    application = createSocialPublisher({
      databasePath: join(directory, "queue.db"), statusBearer: "bluesky-fixture-private-status-only",
      cmsOrigin, enableDelivery: true, autoProcess: false, now: () => now,
      providerConfig: { type: "bluesky", baseUrl: fixtureOrigin, account, accountId, appPassword, fixture: true },
      cmsFetch: async (address, options) => {
        assert.equal(new URL(address).origin, cmsOrigin);
        if (address.endsWith("/v1/extensions/catalog")) {
          assert.deepEqual(options.headers, { accept: "application/json" });
          return Response.json({ ok: true, data: { plugins: [{ status, manifest: { key: "social_publisher" } }] } });
        }
        assert.equal(address, cmsOrigin + "/v1/auth/me");
        const user = options.headers["x-cms-session"];
        assert.ok([author, reviewer].includes(user));
        return Response.json({ ok: true, data: { authenticated: true, user: {
          id: user === author ? 1 : 2, status: "active",
          permissions: user === author ? ["social.edit", "social.approve"] : ["social.approve"],
        } } });
      },
      providerFetch: async (address, options) => {
        const url = new URL(address);
        assert.equal(url.origin, fixtureOrigin);
        assert.equal(options.redirect, "error");
        assert.equal(options.credentials, "omit");
        if (url.pathname === "/xrpc/com.atproto.server.createSession") {
          assert.equal(options.method, "POST");
          assert.equal(options.headers.authorization, undefined);
          assert.deepEqual(JSON.parse(options.body), { identifier: account, password: appPassword });
          if (mode === "deactivate") status = "inactive";
          return Response.json({ handle: account, did: mode === "wrong-account" ? "did:plc:" + "b".repeat(24) : accountId,
            accessJwt: jwt, refreshJwt: "fixture.never-used.token", active: true });
        }
        if (url.pathname === "/xrpc/com.atproto.repo.createRecord") {
          assert.equal(options.method, "POST");
          assert.equal(options.headers.authorization, "Bearer " + jwt);
          assert.equal(status, "active");
          const value = JSON.parse(options.body);
          writes.push(value);
          assert.equal(value.repo, accountId);
          assert.equal(value.collection, collection);
          assert.equal(value.validate, true);
          assert.match(value.rkey, /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/u);
          assert.deepEqual(Object.keys(value.record).sort(), ["$type", "createdAt", "text"]);
          assert.equal(value.record.$type, collection);
          assert.equal(value.record.createdAt, new Date(now).toISOString());
          const uri = "at://" + accountId + "/" + collection + "/" + value.rkey;
          assert.equal(records.has(value.rkey), false);
          records.set(value.rkey, { uri, cid, value: value.record });
          if (mode === "lost") throw new Error("Simulated lost write response");
          return Response.json({ uri, cid });
        }
        assert.equal(url.pathname, "/xrpc/com.atproto.repo.getRecord");
        assert.equal(options.method, "GET");
        assert.equal(options.headers.authorization, undefined);
        assert.equal(url.searchParams.get("repo"), accountId);
        assert.equal(url.searchParams.get("collection"), collection);
        const record = records.get(url.searchParams.get("rkey"));
        return record ? Response.json(record) : Response.json({ error: "RecordNotFound" }, { status: 404 });
      },
    });
    application.server.listen(0, "127.0.0.1");
    await once(application.server, "listening");
  }
  t.after(async () => {
    await application?.close();
    await rm(directory, { recursive: true, force: true });
  });
  await start();
  async function call(path, { body, actor = author, expected = 200 } = {}) {
    const response = await fetch("http://127.0.0.1:" + application.server.address().port + path, {
      method: body ? "POST" : "GET", headers: { authorization: "Bearer " + actor,
        ...(body && { "content-type": "application/json" }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    assert.doesNotMatch(JSON.stringify(data), /fake-only-test-pass|application-token|never-used/u);
    return data;
  }
  const input = (details = {}) => ({ request_id: randomUUID(), text: "Fictitious Bluesky status.", visibility: "public", warning: "",
    deliver_at: new Date(now).toISOString(), ...details });
  async function makeApproved(draft = input()) {
    const post = await call(route, { body: draft, expected: 201 });
    const path = route + "/" + post.id;
    const approval = { expected_revision: 1, decision: "approve" };
    await call(path + "/approve", { body: approval, expected: 403 });
    await call(path + "/approve", { body: { ...approval, expected_revision: 2 }, actor: reviewer, expected: 409 });
    await call(path + "/approve", { body: approval, actor: reviewer });
    return post;
  }
  return {
    input, call, makeApproved, writes, records,
    process: async (expected = 200) => (await call("/v1/admin/process", { body: {}, actor: reviewer, expected })).processed,
    setMode: value => { mode = value; },
    enable: () => { status = "active"; },
    restart: async () => { await application.close(); await start(); },
  };
}

test("Bluesky preserves approved public text and checks the fixed account and CMS activation", async t => {
  const f = await fixture(t);
  for (const details of [{ visibility: "unlisted" }, { visibility: "private" }, { warning: "Do not erase" },
    { text: "a".repeat(301) }, { text: ("a" + "\u0301".repeat(40)).repeat(50) }]) {
    await f.call(route, { body: f.input(details), expected: 400 });
  }

  const unrelated = await f.makeApproved();
  f.setMode("wrong-account");
  assert.equal((await f.process()).state, "failed");
  assert.equal(f.writes.length, 0);
  const failed = await f.call(route + "/" + unrelated.id);
  assert.equal(failed.history[0].reason, "provider_account_mismatch");

  const graphemes = "👩‍🔬".repeat(250);
  const input = f.input({ text: graphemes });
  const drafted = await f.makeApproved(input);
  assert.equal(drafted.preview.text, graphemes);
  assert.deepEqual(drafted.preview.destination, { account, account_id: accountId, instance: fixtureOrigin, provider: "bluesky", simulated: true });
  f.setMode("deactivate");
  await f.process(409);
  assert.equal(f.writes.length, 0);
  const held = await f.call(route + "/" + drafted.id);
  assert.equal(held.state, "approved");
  assert.equal(held.attempts, 0);
  f.setMode("ready");
  f.enable();

  const delivered = await f.process();
  assert.equal(delivered.state, "delivered");
  assert.equal(f.writes.length, 1);
  const [written] = f.writes;
  assert.equal(written.record.text, drafted.preview.text);
  assert.equal(delivered.receipt.id, "at://" + accountId + "/" + collection + "/" + written.rkey);
  assert.equal(delivered.receipt.url, "https://bsky.app/profile/" + accountId + "/post/" + written.rkey);
  const checked = await f.call(route + "/" + drafted.id + "/verify", { actor: reviewer, body: { expected_revision: 1 } });
  assert.equal(checked.verified, true);
  assert.equal(f.writes.length, 1);
  assert.equal(await f.process(), null);
});

test("Bluesky never resends an ambiguous write and reconciles only its persisted attempt", async t => {
  const f = await fixture(t);
  const approved = await f.makeApproved();
  f.setMode("lost");
  const uncertain = await f.process();
  assert.equal(uncertain.state, "needs_review");
  assert.equal(uncertain.receipt, null);
  const [sent] = f.writes;
  const record = f.records.get(sent.rkey);
  assert.equal(uncertain.reconciliation_status_id, record.uri);
  await f.restart();
  assert.equal(await f.process(), null);
  assert.equal(f.writes.length, 1);
  const path = route + "/" + approved.id;
  assert.equal((await f.call(path)).reconciliation_status_id, record.uri);
  const reconcile = (id, expected = 200) => f.call(path + "/reconcile", {
    actor: reviewer, body: { status_id: id, expected_revision: 1 }, expected,
  });
  await reconcile(record.uri.replace(/[^/]+$/u, "2222222222222"), 409);
  f.records.set(sent.rkey, { ...record, value: { ...record.value, text: "Different actual text." } });
  await reconcile(record.uri, 409);
  f.records.set(sent.rkey, { ...record, value: { ...record.value, embed: { $type: "unapproved" } } });
  await reconcile(record.uri, 409);
  f.records.set(sent.rkey, record);
  const delivered = await reconcile(record.uri);
  assert.equal(delivered.state, "delivered");
  assert.equal(delivered.receipt.id, record.uri);
  assert.equal(f.writes.length, 1);
  await reconcile(record.uri, 409);
});
