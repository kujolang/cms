import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { formDefinition } from "../src/form.mjs";
import { createFormsServer } from "../src/server.mjs";

const origin = "https://forms.example.test";
const adminBearer = "test-forms-operator-token-0123456789";
const key = "test-quote";
const definition = {
  label: "Request a quote", published: true,
  fields: [
    { key: "email", label: "Email", type: "email", required: true },
    { key: "topic", label: "Topic", type: "select", options: ["Quote", "General"], required: true },
    { key: "postal", label: "Postal code", type: "text", required: true, when: { field: "topic", equals: "Quote" } },
  ],
};

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "forms-builder-"));
  const databasePath = join(directory, "forms.sqlite");
  const instances = [];
  t.after(async () => {
    await Promise.all(instances.map((app) => app.close()));
    await rm(directory, { recursive: true, force: true });
  });
  async function boot() {
    const app = createFormsServer({ origin, adminBearer, databasePath, ...options });
    instances.push(app);
    await new Promise((done) => app.server.listen(0, "127.0.0.1", done));
    const base = "http://127.0.0.1:" + app.server.address().port;
    function request(path, body, { admin = false, bearer, requestOrigin = origin } = {}) {
      const headers = { origin: requestOrigin };
      if (body) headers["content-type"] = "application/json";
      if (admin || bearer) headers.authorization = "Bearer " + (bearer ?? adminBearer);
      return fetch(base + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
    }
    const operator = (path, body) => request("/v1/admin/" + path, body, { admin: true });
    const save = (revision, form = definition) => operator("forms", { key, revision, definition: form });
    const submit = (values, revision = 1, website = "") =>
      request(`/v1/forms/${key}/submissions`, { revision, values, website });
    return { app, base, request, operator, save, submit };
  }
  return { boot, databasePath };
}

test("published forms enforce typed and conditional fields on the server", async (t) => {
  const { boot } = await fixture(t);
  const { request, operator, save, submit } = await boot();
  assert.equal((await request("/v1/admin/inbox")).status, 401);
  assert.equal((await request("/admin")).status, 200);
  assert.deepEqual((await (await operator("templates")).json()).items.map((item) => item.key), ["contact", "service-inquiry", "demo-request"]);
  assert.equal((await save(0, { ...definition, published: false })).status, 200);
  assert.equal((await request(`/forms/${key}`)).status, 404);
  assert.equal((await save(0)).status, 409);
  assert.equal((await save(1)).status, 200);
  const page = await request(`/forms/${key}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal((await submit({ email: "reader@example.test", topic: "Quote" }, 1)).status, 409);
  const missing = await submit({ email: "reader@example.test", topic: "Quote" }, 2);
  assert.equal(missing.status, 422);
  assert.equal((await missing.json()).field, "postal");
  assert.equal((await submit({ email: "reader@example.test", topic: "General", postal: "12345" }, 2)).status, 422);
  assert.equal((await submit({ email: "bad-address", topic: "General" }, 2)).status, 422);
  assert.equal((await submit({ email: "reader@example.test", topic: "Quote", postal: "12345" }, 2)).status, 202);
  assert.equal((await submit({ email: "reader@example.test", topic: "General" }, 2)).status, 202);
  const summary = await operator("summary");
  assert.deepEqual(await summary.json(), { forms: 1, pending: 2 });
  assert.deepEqual(await (await operator("overview")).json(), { items: [
    { key, revision: 2, published: true, submissions: 2, pending: 2, notification_failures: 0 },
  ] });
});

test("an operator can inspect the exact definition behind an older submission", async (t) => {
  const reportingBearer = "test-forms-reporting-token-0123456789";
  const { boot } = await fixture(t, { reportingBearer });
  const { operator, request, save, submit } = await boot();
  assert.equal((await save(0)).status, 200);
  assert.equal((await submit({ email: "reader@example.test", topic: "General" })).status, 202);
  assert.equal((await save(1, { ...definition, label: "Updated quote form" })).status, 200);
  const historic = "forms/" + key + "/revisions/1";
  assert.equal((await (await operator(historic)).json()).label, definition.label);
  assert.equal((await (await operator("inbox")).json()).items[0].revision, 1);
  assert.equal((await operator("forms/" + key + "/revisions/3")).status, 404);
  assert.equal((await request("/v1/admin/" + historic, undefined, { bearer: reportingBearer })).status, 401);
});

test("a scoped reporter sees aggregate current notification failures and cannot access submissions or author forms", async (t) => {
  const reportingBearer = "forms-test-reporting-bearer-0123456789";
  const { boot } = await fixture(t, {
    reportingBearer,
    notificationUrl: "https://operator.example.test/notifications",
    notificationKey: "fixture-notification-key-0123456789",
    fetchImpl: async () => new Response(null, { status: 503 }),
  });
  const { request, operator, save, submit } = await boot();
  const report = (path, body) => request("/v1/admin/" + path, body, { bearer: reportingBearer });
  assert.equal((await request("/v1/admin/overview")).status, 401);
  assert.equal((await save(0)).status, 200);
  assert.equal((await operator("forms", { key: "a-draft", revision: 0, definition: { ...definition, published: false } })).status, 200);
  assert.equal((await submit({ email: "private@example.test", topic: "General" })).status, 202);
  const first = (await (await operator("inbox")).json()).items[0];
  assert.equal((await operator("inbox/" + first.id, { status: "reviewed" })).status, 200);
  assert.equal((await report("inbox")).status, 401);
  assert.equal((await report("forms")).status, 401);
  assert.equal((await report("forms", { key, revision: 1, definition })).status, 401);
  assert.equal((await report("overview", {})).status, 401);
  assert.deepEqual(await (await report("summary")).json(), { forms: 2, pending: 0 });
  assert.deepEqual(await (await report("overview")).json(), { items: [
    { key: "a-draft", revision: 1, published: false, submissions: 0, pending: 0, notification_failures: 0 },
    { key, revision: 1, published: true, submissions: 1, pending: 0, notification_failures: 1 },
  ] });
});

test("honeypot, same-origin restriction, moderation and restart preservation", async (t) => {
  const { boot, databasePath } = await fixture(t);
  const first = await boot();
  assert.equal((await first.save(0)).status, 200);
  assert.equal((await first.request(`/v1/forms/${key}/submissions`, {
    revision: 1, values: {}, website: "",
  }, { requestOrigin: "https://foreign.example.test" })).status, 403);
  assert.equal((await first.submit({}, 1, "spam bot")).status, 202);
  assert.equal((await first.submit({ email: "a@example.test", topic: "General" })).status, 202);
  const { items } = await (await first.operator("inbox")).json();
  assert.equal(items.length, 1);
  assert.equal((await first.operator("inbox/" + items[0].id, { status: "reviewed" })).status, 200);
  await first.app.close();
  const resumed = await boot();
  assert.equal((await stat(databasePath)).mode & 0o077, 0);
  assert.equal((await resumed.request(`/v1/forms/${key}`)).status, 200);
  const kept = (await (await resumed.operator("inbox?status=reviewed")).json()).items[0];
  assert.equal(kept.values.email, "a@example.test");
  assert.equal(kept.revision, 1);
});

test("notifications are signed, exclude submitted data, and expose retry status", async (t) => {
  const notificationKey = "fixture-notification-key-0123456789";
  const recorded = [];
  const { boot } = await fixture(t, {
    notificationUrl: "https://operator.example.test/notifications", notificationKey,
    fetchImpl: async (url, options) => {
      recorded.push({ url, options });
      return new Response(null, { status: recorded.length === 1 ? 503 : 204 });
    },
  });
  const { operator, save, submit } = await boot();
  await save(0);
  assert.equal((await submit({ email: "private@example.test", topic: "General" })).status, 202);
  const deliveryStatus = async () => (await (await operator("inbox")).json()).items[0];
  let item;
  for (let count = 0; count < 20; count += 1) {
    item = await deliveryStatus();
    if (item.notification === "failed") break;
    await sleep(20);
  }
  assert.equal(item.notification, "failed");
  assert.equal((await (await operator("overview")).json()).items[0].notification_failures, 1);
  assert.equal((await operator(`inbox/${item.id}/notify`, {})).status, 202);
  for (let count = 0; count < 20 && item.notification !== "sent"; count += 1) {
    await sleep(20);
    item = await deliveryStatus();
  }
  assert.equal(item.notification, "sent");
  assert.equal((await (await operator("overview")).json()).items[0].notification_failures, 0);
  assert.equal(recorded.length, 2);
  for (const { url, options } of recorded) {
    assert.equal(url, "https://operator.example.test/notifications");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["idempotency-key"], item.id);
    assert.equal(options.headers["x-kujo-signature"], "sha256=" + createHmac("sha256", notificationKey).update(options.body).digest("hex"));
    assert.ok(!options.body.includes("private@example.test"));
  }
});

test("rate admission is bounded and retention can be previewed before deleting", async (t) => {
  let instant = Date.parse("2026-10-01T00:00:00Z");
  const { boot } = await fixture(t, { retentionDays: 7, now: () => instant });
  const { operator, save, submit } = await boot();
  await save(0);
  const values = { email: "private@example.test", topic: "General" };
  assert.equal((await submit(values)).status, 202);
  for (let count = 0; count < 19; count += 1) assert.equal((await submit({}, 1, "spam")).status, 202);
  assert.equal((await submit(values)).status, 429);
  const { items } = await (await operator("inbox")).json();
  assert.equal(items.length, 1);
  await operator("inbox/" + items[0].id, { status: "archived" });
  instant += 8 * 86_400_000;
  assert.equal((await (await operator("prune", { apply: false })).json()).count, 1);
  assert.equal((await (await operator("inbox")).json()).items.length, 1);
  assert.equal((await (await operator("prune", { apply: true })).json()).count, 1);
  assert.equal((await (await operator("inbox")).json()).items.length, 0);
  assert.equal((await submit(values)).status, 202);
});

test("the authenticated inbox filters notification, historic revision, and UTC window, and returns pagination", async t => {
  let time = Date.UTC(2026, 11, 9);
  const { boot } = await fixture(t, { now: () => time });
  const { save, submit, operator, request } = await boot();
  await save(0);
  await submit({ email: "reader@example.test", topic: "General" });
  time += 1000;
  await save(1);
  await submit({ email: "new@example.test", topic: "General" }, 2);
  const find = async query => (await (await operator("inbox?" + query)).json());
  assert.equal((await find("notification=off")).items.length, 2);
  assert.equal((await find("notification=failed")).items.length, 0);
  assert.equal((await find("revision=1")).items[0].revision, 1);
  const current = encodeURIComponent(new Date(time).toISOString());
  assert.equal((await find("from=" + current)).items[0].revision, 2);
  const earlier = await find("before=" + current);
  assert.equal(earlier.items[0].revision, 1);
  assert.equal(earlier.next_offset, null);
  assert.equal((await operator("inbox?revision=1&revision=2")).status, 400);
  assert.equal((await operator("inbox?offset=0x0")).status, 400);
  assert.equal((await request("/v1/admin/inbox?notification=off")).status, 401);
  for (let i = 0; i < 25; i++) {
    time += 60_001;
    assert.equal((await submit({ email: "fixture-" + i + "@example.test", topic: "General" }, 2)).status, 202);
  }
  const page = await find("revision=2");
  assert.equal(page.items.length, 25);
  assert.equal(page.next_offset, 25);
  const final = await find("revision=2&offset=" + page.next_offset);
  assert.equal(final.items.length, 1);
  assert.equal(final.next_offset, null);
});

test("authored field and option lists reject missing items", () => {
  assert.throws(() => formDefinition({ ...definition, fields: Array(1) }), /unsupported fields/u);
  assert.throws(() => formDefinition({ ...definition, fields: [{ ...definition.fields[1], options: Array(2) }] }), /characters/u);
});


test("a late failure from a second notification attempt cannot overwrite delivery", async t => {
  const requested = Promise.withResolvers();
  const finishFirst = Promise.withResolvers();
  t.after(() => finishFirst.resolve());
  let attempts = 0;
  const { boot } = await fixture(t, {
    notificationUrl: "https://operator.example.test/notifications",
    notificationKey: "fixture-notification-key-0123456789",
    fetchImpl: async () => {
      if (++attempts !== 1) return new Response(null, { status: 204 });
      requested.resolve();
      await finishFirst.promise;
      return new Response(null, { status: 503 });
    },
  });
  const first = await boot();
  const second = await boot();
  try {
    await first.save(0);
    const submit = await first.submit({ email: "private@example.test", topic: "General" });
    assert.equal(submit.status, 202);
    await requested.promise;
    const { items: [pending] } = await (await second.operator("inbox")).json();
    assert.equal((await second.operator("inbox/" + pending.id + "/notify", {})).status, 202);
    await second.app.close();
  } finally {
    finishFirst.resolve();
    await first.app.close();
  }
  const reopened = await boot();
  const { items: [receipt] } = await (await reopened.operator("inbox")).json();
  assert.equal(receipt.notification, "sent");
  assert.equal(attempts, 2);
});

test("form presentation is bounded and optional", () => {
  const definition = {
    label: "Workshop",
    published: false,
    fields: [{ key: "name", label: "Name", type: "text", required: true }],
  };
  assert.deepEqual(formDefinition(definition), definition);
  const presentation = { palette: "ink", layout: "two_columns", density: "compact", submit_label: "Reserve", success_message: "See you Saturday." };
  assert.deepEqual(formDefinition({ ...definition, presentation }).presentation, presentation);
  assert.throws(() => formDefinition({ ...definition, presentation: { palette: 'ink" style="color:red' } }), /supported form style/u);
  assert.throws(() => formDefinition({ ...definition, presentation: { submit_label: "" } }), /submit_label/u);
});

test("form definitions reject presentation values that are not JSON records", () => {
  for (const presentation of [new Date(0), new Map()]) {
    assert.throws(() => formDefinition({ ...definition, presentation }), /unsupported fields/u);
  }
  const presentation = Object.assign(Object.create(null), { palette: "sand" });
  assert.deepEqual(formDefinition({ ...definition, presentation }).presentation, { palette: "sand" });
});

test("a repeated operator notification request acknowledges the in-flight delivery", async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let requests = 0;
  const { boot } = await fixture(t, {
    notificationUrl: "https://operator.example.test/notifications",
    notificationKey: "fixture-notification-key-0123456789",
    fetchImpl: async () => {
      requests += 1;
      started.resolve();
      await finish.promise;
      return new Response(null, { status: 204 });
    },
  });
  const { operator, save, submit } = await boot();
  try {
    await save(0);
    assert.equal((await submit({ email: "private@example.test", topic: "General" })).status, 202);
    await started.promise;
    const { items: [{ id }] } = await (await operator("inbox")).json();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await operator(`inbox/${id}/notify`, {});
      assert.equal(response.status, 202);
      assert.deepEqual(await response.json(), { accepted: true });
    }
    assert.equal(requests, 1);
  } finally {
    finish.resolve();
  }
});

test("only published forms allow an explicitly configured HTTPS parent", async t => {
  const policy = async (request,path) => (await request(path)).headers.get("content-security-policy");
  const publicPath = "/forms/" + key;
  for (const embedOrigin of [undefined,"https://site.example"]) {
    const {boot} = await fixture(t,{embedOrigin});
    const {save,request} = await boot();
    assert.match(await policy(request,publicPath),/frame-ancestors 'none'/);
    assert.equal((await save(0)).status,200);
    assert.ok((await policy(request,publicPath)).endsWith("frame-ancestors " + (embedOrigin ?? "'none'")));
    assert.match(await policy(request,"/admin"),/frame-ancestors 'none'/);
    assert.match(await policy(request,"/v1/forms/"+key),/frame-ancestors 'none'/);
  }
  for (const embedOrigin of ["https://*.example","http://site.example","https://site.example/path"]) {
    const {boot} = await fixture(t,{embedOrigin});
    await assert.rejects(boot);
  }
});
