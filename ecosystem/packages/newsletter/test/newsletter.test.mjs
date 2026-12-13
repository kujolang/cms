import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resendSender, resendVerifier } from "../src/provider.mjs";
import { createNewsletterStore } from "../src/store.mjs";

const day = 86_400_000;
function fixture(t) {
  const sent = [];
  let date = Date.UTC(2026, 11, 9);
  let fail = false;
  const store = createNewsletterStore({ databasePath: ":memory:", secret: randomBytes(32).toString("hex"),
    publicOrigin: "https://newsletter.example", segments: ["general", "editors"], now: () => date,
    send: async (mail) => {
      sent.push(mail);
      if (fail) throw new Error("Temporary outage");
      return "sandbox_" + mail.id;
    },
  });
  t.after(() => store.close());
  const signup = (email, segment = "general") => store.subscribe({ email, segment, consent: true, consentVersion: "test-v1" });
  const getToken = (mail) => new URL(mail.text.match(/https:[^\s]+/u)[0]).searchParams.get("token");
  const schedule = (segment = "general", at = date) => {
    const item = store.create({ segment, subject: "Our first campaign", body: "A fixture issue." });
    store.schedule(item.id, new Date(at).toISOString());
    return item.id;
  };
  return { store, sent, signup, getToken, schedule, now: () => date, advance: (ms) => { date += ms; },
    fail: (value) => { fail = value; } };
}

test("double opt-in, segmentation, scheduling, reports, and unsubscribe", async (t) => {
  const app = fixture(t);
  const { store, signup, sent, getToken, schedule } = app;
  assert.throws(() => store.subscribe({ email: "a@example.test", segment: "general", consent: false }), { status: 400 });
  signup("reader@example.test");
  signup("READER@example.test");
  signup("editor@example.test", "editors");
  assert.equal(store.stats().active, 0);
  assert.equal((await store.work()).processed, 2);
  assert.equal(sent.length, 2);
  for (const mail of sent) assert.equal(store.confirm(getToken(mail)).subscribed, true);
  assert.equal(store.subscribers("general")[0].consent_version, "test-v1");
  const draft = store.create({ subject: "Audience review", body: "Draft text", segment: "general" });
  assert.deepEqual(store.preview(draft.id), { id: draft.id, subject: "Audience review", body: "Draft text", segment: "general", eligible: 1 });
  assert.equal(store.stats().queued, 0);
  const id = schedule("general", app.now() + 3000);
  assert.equal((await store.work()).processed, 0);
  app.advance(3000);
  assert.equal((await store.work()).processed, 1);
  const mail = sent.at(-1);
  assert.equal(mail.to, "reader@example.test");
  assert.deepEqual(store.report(id).deliveries, { accepted: 1 });
  assert.equal(store.report(id).state, "completed");
  assert.deepEqual(store.unsubscribe(getToken(mail)), { unsubscribed: true });
  assert.deepEqual(store.unsubscribe(getToken(mail)), { unsubscribed: true });
  assert.throws(() => schedule(), { status: 409 });
});

test("invalid, expired and superseded confirmation links do not confer consent", async (t) => {
  const app = fixture(t);
  app.signup("reader@example.test");
  await app.store.work();
  const old = app.getToken(app.sent.at(-1));
  assert.throws(() => app.store.confirm(old.slice(0, -1)), { status: 400 });
  app.advance(day);
  assert.throws(() => app.store.confirm(old), { status: 400 });
  app.signup("reader@example.test");
  await app.store.work();
  assert.throws(() => app.store.confirm(old), { status: 400 });
  assert.deepEqual(app.store.confirm(app.getToken(app.sent.at(-1))), { subscribed: true });
});

test("provider retries preserve message identity and never schedule additional deliveries", async (t) => {
  const app = fixture(t);
  app.signup("reader@example.test");
  app.fail(true);
  await app.store.work();
  assert.equal(app.store.stats().queued, 1);
  app.fail(false);
  app.advance(60_000);
  await app.store.work();
  assert.equal(app.sent.length, 2);
  assert.deepEqual(app.sent[0], app.sent[1]);
  assert.equal(app.store.stats().queued, 0);
});

test("unsubscribe suppresses already queued but unsent campaign messages", async (t) => {
  const app = fixture(t);
  app.signup("reader@example.test");
  await app.store.work();
  app.store.confirm(app.getToken(app.sent.at(-1)));
  const first = app.schedule();
  await app.store.work();
  assert.equal(app.store.report(first).state, "completed");
  const future = app.schedule("general", app.now() + 1000);
  app.store.unsubscribe(app.getToken(app.sent.at(-1)));
  app.advance(1000);
  await app.store.work();
  assert.equal(app.sent.length, 2);
  assert.deepEqual(app.store.report(future).deliveries, { skipped: 1 });
});

test("Resend adapter uses the fixed endpoint and stable idempotency key", async () => {
  const send = resendSender({ apiKey: "fixture-key", from: "News <news@example.test>", postalAddress: "1 Fixture Road",
    fetcher: async (url, request) => {
      assert.equal(url, "https://api.resend.com/emails");
      assert.equal(request.redirect, "error");
      assert.equal(request.headers["idempotency-key"], "kujo-newsletter/job-1");
      const body = JSON.parse(request.body);
      assert.deepEqual(body.to, ["reader@example.test"]);
      assert.equal(body.headers["List-Unsubscribe"], "<https://newsletter.example/unsubscribe>");
      assert.match(body.text, /1 Fixture Road/u);
      return Response.json({ id: "receipt-1" });
    },
  });
  const id = await send({ id: "job-1", to: "reader@example.test", subject: "Fixture", text: "Test", unsubscribe: "https://newsletter.example/unsubscribe" });
  assert.equal(id, "receipt-1");
});

test("Resend signature verification matches Svix's reference vector", () => {
  const stamp = "1731705121";
  const verify = resendVerifier("whsec_plJ3nmyCDGBKInavdOK15jsl", () => Number(stamp) * 1000);
  const headers = { "svix-timestamp": stamp, "svix-id": "msg_loFOjxBNrRLzqYUf",
    "svix-signature": "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=" };
  const raw = Buffer.from('{"event_type":"ping","data":{"success":true}}');
  assert.equal(verify(headers, raw), true);
  assert.equal(verify(headers, Buffer.concat([raw, Buffer.from("\n")])), false);
});

test("campaign outcomes survive restart and reject older and repeated observations", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "newsletter-outcomes-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const now = Date.UTC(2026, 11, 9);
  const recipient = "reader@example.test";
  const sent = [];
  const options = { databasePath: join(directory, "mail.sqlite"), secret: randomBytes(32).toString("hex"),
    publicOrigin: "https://newsletter.example", segments: ["general"], now: () => now,
    send: async (message) => { const id = randomUUID(); sent.push({ ...message, id }); return id; } };
  let store = createNewsletterStore(options);
  try {
    store.subscribe({ email: recipient, segment: "general", consent: true, consentVersion: "test-v1" });
    await store.work();
    store.confirm(new URL(sent[0].text.match(/https:[^\s]+/u)[0]).searchParams.get("token"));
    const campaign = store.create({ segment: "general", subject: "Fictional campaign", body: "A fixture issue." });
    store.schedule(campaign.id, new Date(now).toISOString());
    await store.work();
    const report = { emailId: sent[1].id, recipient, status: "delivered", at: now };
    store.recordOutcome(report);
    store.recordOutcome({ ...report, status: "bounced" });
    store.close();
    store = createNewsletterStore(options);
    store.recordOutcome(report);
    store.recordOutcome({ ...report, at: now - 1 });
    assert.deepEqual(store.report(campaign.id).provider_outcomes, { delivered: 0, bounced: 1 });
  } finally { store.close(); }
});

test("operator campaign inventory filters current state, segment and date, pages, and omits message text", t => {
  const { store, advance, now } = fixture(t);
  const older = store.create({ subject: "Previous draft", body: "private copy", segment: "editors" });
  advance(1);
  const recent = store.create({ subject: "All subscribers", body: "private copy", segment: "all" });
  assert.deepEqual(store.campaigns({ segment: "editors" }).items.map(row => row.id), [older.id]);
  assert.deepEqual(store.campaigns({ segment: "all" }).items.map(row => row.id), [recent.id]);
  assert.deepEqual(store.campaigns({ since: now() }).items.map(row => row.id), [recent.id]);
  assert.deepEqual(store.campaigns({ state: "completed" }).items, []);
  for (let i = 0; i < 30; i++) store.create({ subject: "Archive " + i, body: "hidden", segment: "general" });
  const first = store.campaigns({ state: "draft" }), second = store.campaigns({ offset: first.next_offset });
  assert.equal(first.items.length, 25);
  assert.equal(second.items.length, 7);
  assert.equal(second.next_offset, null);
  assert.equal(new Set([...first.items, ...second.items].map(row => row.id)).size, 32);
  assert.ok(first.items.every(row => !Object.hasOwn(row, "body")));
  assert.throws(() => store.campaigns({ state: "bad" }), { status: 400 });
});

test("removing a list stops new confirmations and queued sends after restart", async t => {
  const folder = await mkdtemp(join(tmpdir(), "newsletter-retired-list-"));
  const deliveries = [];
  let clock = Date.UTC(2026, 11, 9);
  const base = { databasePath: join(folder, "store.sqlite"), secret: randomBytes(32).toString("hex"),
    publicOrigin: "https://newsletter.example", now: () => clock,
    send: async mail => { deliveries.push(mail); return "fixture_" + mail.id; } };
  let store = createNewsletterStore({ ...base, segments: ["general", "retiring"] });
  t.after(async () => { store.close(); await rm(folder, { recursive: true, force: true }); });
  const subscribe = (email, segment) => store.subscribe({ email, segment, consent: true, consentVersion: "v1" });
  subscribe("active@example.test", "retiring");
  subscribe("pending@example.test", "retiring");
  await store.work();
  const mailToken = address => new URL(deliveries.find(mail => mail.to === address).text.match(/https:[^\s]+/u)[0]).searchParams.get("token");
  store.confirm(mailToken("active@example.test"));
  const queued = store.create({ subject: "Review", body: "Fictional message", segment: "all" });
  store.schedule(queued.id, new Date(clock + 2000).toISOString());
  const draft = store.create({ subject: "Review", body: "Fictional message", segment: "all" });
  store.close();
  store = createNewsletterStore({ ...base, segments: ["general"] });
  assert.equal(store.preview(draft.id).eligible, 0);
  assert.throws(() => store.confirm(mailToken("pending@example.test")), { status: 400 });
  assert.throws(() => store.schedule(draft.id, new Date(clock).toISOString()), { status: 409 });
  clock += 2000;
  await store.work();
  assert.equal(deliveries.length, 2);
  assert.deepEqual(store.report(queued.id).deliveries, { skipped: 1 });
});

test("campaign scheduling rejects local wall times and impossible dates before queuing", t => {
  const { store } = fixture(t);
  const item = store.create({ segment: "general", subject: "Scheduled newsletter", body: "Fixture message." });
  for (const at of ["2026-12-09T10:00:00", "2027-02-30T12:00:00Z", "2026-12-09"]) {
    assert.throws(() => store.schedule(item.id, at), { status: 400, message: /time zone/u });
  }
  assert.equal(store.preview(item.id).eligible, 0);
});


test("an active send retains its lease when its retry window closes", async t => {
  const directory = await mkdtemp(join(tmpdir(), "newsletter-active-lease-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = Date.UTC(2026, 11, 9);
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  let mail;
  let sends = 0;
  const config = { databasePath: join(directory, "newsletter.sqlite"), secret: randomBytes(32).toString("hex"),
    publicOrigin: "https://newsletter.example", segments: ["general"], now: () => time,
    async send(message) {
      if (!message.unsubscribe) { mail = message; return "confirming"; }
      if (++sends === 1) throw new Error("Temporary provider response.");
      requested.resolve();
      await release.promise;
      return { id: "accepted-campaign" };
    },
  };
  const first = createNewsletterStore(config);
  const secondary = createNewsletterStore(config);
  try {
    first.subscribe({ email: "member@example.test", segment: "general", consent: true, consentVersion: "fixture-v1" });
    await first.work();
    first.confirm(new URL(mail.text.match(/https:[^\s]+/u)[0]).searchParams.get("token"));
    const campaign = first.create({ segment: "general", subject: "Fixture news", body: "Fixture body." });
    first.schedule(campaign.id, new Date(time).toISOString());
    await first.work();
    time += 20 * 60 * 60_000 - 1000;
    const sending = first.work();
    await requested.promise;
    try {
      time += 1000;
      assert.deepEqual(await secondary.work(), { processed: 0 });
      assert.equal(secondary.report(campaign.id).state, "scheduled");
    } finally { release.resolve(); await sending; }
    const report = secondary.report(campaign.id);
    assert.equal(report.state, "completed");
    assert.equal(report.deliveries.accepted, 1);
    secondary.recordOutcome({ emailId: "accepted-campaign", recipient: "member@example.test", status: "delivered", at: time });
    assert.equal(secondary.report(campaign.id).provider_outcomes.delivered, 1);
    assert.equal(sends, 2);
  } finally { first.close(); secondary.close(); }
});

test("a local write failure leaves the accepted provider attempt recoverable", async t => {
  const directory = await mkdtemp(join(tmpdir(), "newsletter-result-write-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "newsletter.sqlite");
  const ids = [];
  let time = Date.UTC(2026, 11, 9);
  const store = createNewsletterStore({ databasePath, secret: randomBytes(32).toString("hex"),
    publicOrigin: "https://newsletter.example", segments: ["general"], now: () => time,
    send: async message => { ids.push(message.id); return "stable-provider-receipt"; } });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("CREATE TRIGGER fail_accept BEFORE UPDATE ON outbox WHEN NEW.state='accepted' BEGIN SELECT RAISE(FAIL,'fixture storage error'); END;");
    store.subscribe({ email: "member@example.test", segment: "general", consent: true, consentVersion: "fixture-v1" });
    await assert.rejects(store.work(), /fixture storage error/u);
    assert.equal(db.prepare("SELECT state FROM outbox").get().state, "sending");
    assert.deepEqual(await store.work(), { processed: 0 });
    db.exec("DROP TRIGGER fail_accept");
    time += 60_001;
    assert.deepEqual(await store.work(), { processed: 1 });
    assert.equal(db.prepare("SELECT state FROM outbox").get().state, "accepted");
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
  } finally { db.close(); store.close(); }
});

test("provider body cleanup cannot erase a terminal email rejection", async () => {
  let canceled = false;
  const send = resendSender({ apiKey: "fixture-key", from: "news@example.test", postalAddress: "1 Fixture Road",
    fetcher: async () => new Response(new ReadableStream({ cancel() {
      canceled = true;
      throw new Error("Body interrupted");
    } }), { status: 422 }),
  });
  await assert.rejects(send({ id: "job-1" }), { message: "Email provider HTTP 422.", retryable: false });
  assert.equal(canceled, true);
});
