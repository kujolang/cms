import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createFormsServer } from "../packages/forms-builder/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";

const secret = () => randomBytes(32).toString("hex");

test("Forms Builder consent starts Newsletter double opt-in once", { timeout: 45_000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const formsOperator = secret();
  const newsletterOperator = secret();
  const projectionBearer = secret();
  const notificationKey = secret();
  const origin = "https://forms-letters.example.test";
  const newsletterSite = "https://letters.example.test";
  const notificationPath = "/v1/integrations/forms/submitted";
  const notifications = [];
  const delivered = [];
  let newsletter;
  const formsApp = createFormsServer({
    origin, adminBearer: formsOperator, databasePath: join(scratch, "forms.sqlite"),
    notificationUrl: newsletterSite + notificationPath, notificationKey, newsletterBearer: projectionBearer,
    newsletterMapping: { "letter-signup": { 1: { email: "email", consent: "newsletter_consent", consent_version: "updates_v1", segment: "updates" } } },
    fetchImpl: async (url, options) => {
      assert.equal(url, newsletterSite + notificationPath);
      notifications.push({ headers: options.headers, body: options.body });
      return fetch(newsletter + notificationPath, options);
    },
  });
  const forms = await listen(t, formsApp.server);
  t.after(() => formsApp.close());
  newsletter = await listen(t, createNewsletterServer({
    cmsOrigin: base, publicOrigin: newsletterSite, adminBearer: newsletterOperator, linkSecret: secret(), consentVersion: "updates_v1",
    segments: ["updates"], databasePath: join(scratch, "letter.sqlite"), workerSeconds: 0,
    formsOrigin: forms, formsBearer: projectionBearer, formsNotificationKey: notificationKey,
    deliver: async message => { delivered.push(message); return "fixture-" + delivered.length; },
  }));
  for (const [key, folder, service] of [["forms_builder", "forms-builder", forms], ["newsletter", "newsletter", newsletter]]) {
    const installed = await install(env, key, folder, "plugin");
    const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === key);
    await patch(base, env, "/v1/plugins/" + installed.extension.id, {
      status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
    });
  }
  async function call(baseUrl, path, { token, body, expected = 200 } = {}) {
    const response = await fetch(baseUrl + path, { method: body ? "POST" : "GET",
      headers: { ...(token && { authorization: "Bearer " + token }), ...(body && { "content-type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  const define = revision => call(forms, "/v1/admin/forms", { token: formsOperator, body: {
    key: "letter-signup", revision, definition: { label: "Newsletter form", published: true, fields: [
      { key: "email", label: "Email", type: "email", required: true },
      { key: "newsletter_consent", label: "I agree to receive updates", type: "checkbox", required: false },
      { key: "notes", label: "Private notes", type: "textarea", required: false },
    ] },
  } });
  const submit = (email, consent, revision = 1) => call(forms, "/v1/forms/letter-signup/submissions", { expected: 202, body: {
    revision, website: "", values: { email, newsletter_consent: consent, notes: "Fictitious private notes" },
  } });
  const list = async () => (await call(newsletter, "/v1/subscribers", { token: newsletterOperator })).subscribers;
  async function getNotification(email) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const { items } = await call(forms, "/v1/admin/inbox", { token: formsOperator });
      const found = items.find(item => item.values.email === email && item.notification === "sent");
      if (found) return notifications.find(notification => JSON.parse(notification.body).data.id === found.id);
      await delay(20);
    }
    assert.fail("Forms notification did not settle");
  }
  async function replay(event, expected = 202, headers = event.headers) {
    const response = await fetch(newsletter + notificationPath, { method: "POST", body: event.body, headers });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }

  await define(0);
  await submit("no-consent@example.test", false);
  await getNotification("no-consent@example.test");
  assert.deepEqual(await list(), []);
  await submit("reader@example.test", true);
  const accepted = await getNotification("reader@example.test");
  assert.ok(!accepted.body.includes("reader@example.test") && !accepted.body.includes("private notes"));
  const id = JSON.parse(accepted.body).data.id;
  await call(forms, "/v1/integrations/newsletter/" + id, { token: formsOperator, expected: 401 });
  const projection = await call(forms, "/v1/integrations/newsletter/" + id, { token: projectionBearer });
  assert.deepEqual(Object.keys(projection).sort(), ["consent", "consent_version", "created_at", "email", "form_key", "id", "revision", "segment"]);
  assert.equal((await list())[0].state, "pending");
  await replay(accepted, 401, { ...accepted.headers, "x-kujo-signature": "sha256=" + "0".repeat(64) });
  assert.equal((await replay(accepted)).reused, true);
  await define(1);
  await submit("unmapped@example.test", true, 2);
  await getNotification("unmapped@example.test");
  assert.deepEqual((await list()).map(row => row.email), ["reader@example.test"]);

  const campaign = await call(newsletter, "/v1/campaigns", { token: newsletterOperator, expected: 201, body: {
    subject: "Fixture news", body: "Fictitious newsletter text.", segment: "updates",
  } });
  const schedule = () => ({ at: new Date().toISOString() });
  await call(newsletter, "/v1/campaigns/" + campaign.id + "/schedule", { token: newsletterOperator, body: schedule(), expected: 409 });
  await call(newsletter, "/v1/work", { token: newsletterOperator, body: {} });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].to, "reader@example.test");
  const confirmation = /https:\/\/letters\.example\.test\/confirm\?token=[^\s]+/u.exec(delivered[0].text);
  assert.ok(confirmation);
  await call(newsletter, "/confirm", { body: { token: new URL(confirmation[0]).searchParams.get("token") } });
  assert.equal((await list())[0].state, "active");
  await call(newsletter, "/v1/campaigns/" + campaign.id + "/schedule", { token: newsletterOperator, body: schedule() });
  await call(newsletter, "/v1/work", { token: newsletterOperator, body: {} });
  assert.equal(delivered.length, 2);
  await call(newsletter, "/unsubscribe", { body: { token: new URL(delivered[1].unsubscribe).searchParams.get("token") } });
  assert.equal((await replay(accepted)).reused, true);
  assert.equal((await list())[0].state, "unsubscribed");
  await call(newsletter, "/v1/work", { token: newsletterOperator, body: {} });
  assert.equal(delivered.length, 2);
});
