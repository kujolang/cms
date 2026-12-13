import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createNewsletterServer } from "../src/server.mjs";
import { resendSender } from "../src/provider.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p14-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const sandbox = [];
const signingKey = randomBytes(32);
const webhookPath = "/v1/integrations/resend/webhook";
async function webhook(event, { id = "msg_" + randomUUID(), offset = 0, corrupt = false, expected = 200 } = {}) {
  const raw = JSON.stringify(event, null, 2);
  const stamp = String(Math.floor(Date.now() / 1000) + offset);
  const sign = (key) => "v1," + createHmac("sha256", key).update(id + "." + stamp + "." + raw).digest("base64");
  const response = await fetch(connectorOrigin + webhookPath, {
    method: "POST", headers: { "content-type": "application/json", "svix-id": id, "svix-timestamp": stamp,
      "svix-signature": sign(randomBytes(32)) + " " + sign(signingKey) },
    body: corrupt ? raw.replace("email.delivered", "email.bounced") : raw,
  });
  assert.equal(response.status, expected, await response.text());
}
function outcome(id, to, at, type = "email.delivered") {
  return { type, created_at: new Date(at).toISOString(),
    data: { email_id: id, to: [to], subject: "Private provider fixture", from: "news@example.test",
      bounce: { message: "Private diagnostic data" } } };
}
const deliver = resendSender({ apiKey: "fixture", from: "news@example.test", postalAddress: "1 Fixture Road", fetcher: async (url, request) => {
  assert.equal(url, "https://api.resend.com/emails");
  assert.match(request.headers["idempotency-key"], /^kujo-newsletter\//u);
  const message = JSON.parse(request.body);
  const id = randomUUID();
  sandbox.push({ ...message, id });
  if (message.subject === "Fixture issue") {
    await webhook(outcome(id, message.to[0], Date.now()), { expected: 503 });
  }
  return Response.json({ id });
} });
const connector = createNewsletterServer({ cmsOrigin: origin, publicOrigin: "https://newsletter.example.test", adminBearer,
  linkSecret: secret(), workerSeconds: 0, databasePath: join(dir, "newsletter.sqlite"),
  deliver, resendWebhookSecret: "whsec_" + signingKey.toString("base64") });
connector.listen(0, "127.0.0.1");
await once(connector, "listening");
const connectorOrigin = "http://127.0.0.1:" + connector.address().port;
await new Promise((done) => probe.close(done));
const cms = spawn(process.env.KUJO_BIN ?? "kujo", ["run", "--interpreter", "backend/runtime/main.kujo"], {
  cwd: root,
  env: {
    ...process.env,
    CMS_API_HOST: "127.0.0.1",
    CMS_API_PORT: String(port),
    CMS_SITE_URL: origin,
    CMS_DB_PATH: join(dir, "cms.sqlite"),
    CMS_MEDIA_STORE_DIR: join(dir, "media"),
    CMS_EXTENSION_INBOX_DIR: join(dir, "inbox"),
    CMS_EXTENSION_STORE_DIR: join(dir, "store"),
    CMS_API_TOKEN: bootstrapBearer,
    CMS_ENV: "development",
    CMS_ALLOW_BOOTSTRAP_TOKEN: "true",
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_NEWSLETTER_BEARER: adminBearer,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let spawnError;
cms.once("error", (error) => { spawnError = error; });
let output = "";
for (const stream of [cms.stderr, cms.stdout]) stream.on("data", (chunk) => {
  output = (output + chunk.toString()).slice(-4_000);
});

async function call(path, { method = "GET", body, token = bootstrapBearer, headers = {} } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { ...headers, ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5_000),
  });
  return { path, status: response.status, body: await response.json() };
}
function check(response, status) {
  assert.equal(response.status, status, () => response.path + " returned HTTP " + response.status +
    (typeof response.body?.error?.code === "string" ? " (" + response.body.error.code + ")" : ""));
  return response.body.data;
}
try {
  let ready = false;
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (spawnError) throw spawnError;
    if (cms.exitCode !== null) break;
    try {
      const response = await fetch(origin + "/v1/plugins", {
        headers: { authorization: "Bearer " + bootstrapBearer }, signal: AbortSignal.timeout(500),
      });
      const payload = await response.json();
      ready = response.ok && payload.ok === true && Array.isArray(payload.data?.items);
    } catch {}
    if (ready) break;
    await setTimeout(250);
  }
  assert.ok(ready, output);
  const manifest = JSON.parse(await readFile(join(packageRoot, "kujo-plugin.json"), "utf8"));
  check(await call("/v1/plugins/validate", { method: "POST", body: manifest }), 200);
  console.log("CMS manifest validated");
  const release = JSON.parse(await readFile(join(packageRoot, "dist/release.json"), "utf8"));
  assert.equal(release.version, manifest.version);
  const zip = await readFile(join(packageRoot, "dist", release.artifact));
  assert.equal(createHash("sha256").update(zip).digest("hex"), release.sha256);
  assert.equal(zip.length, release.size_bytes);
  const installed = check(await call("/v1/extensions/packages/upload", { method: "POST", body: { data_base64: zip.toString("base64") } }), 200);
  assert.equal(installed.kind, "plugin");
  assert.equal(installed.package.sha256, release.sha256);
  console.log("CMS uploaded ZIP and verified its detached SHA-256");
  const plugin = check(await call("/v1/plugins"), 200).items.find((item) => item.plugin_key === manifest.key);
  assert.equal(plugin.status, "inactive");
  let catalog = check(await call("/v1/extensions/catalog", { token: null }), 200);
  assert.ok(!catalog.plugins.some((item) => item.manifest.key === manifest.key));
  const config = JSON.parse(plugin.config_json);
  await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { config: { ...config, settings: { ...config.settings, service_url: connectorOrigin } }, status: "active" } }).then((response) => check(response, 200));
  catalog = check(await call("/v1/extensions/catalog", { token: null }), 200);
  assert.ok(catalog.plugins.some((item) => item.manifest.key === manifest.key));
  const connectors = check(await call("/v1/ai/connectors"), 200);
  const connectorKey = connectors.items.find((item) => item.source_key === manifest.key).key;
  check(await call("/v1/ai/connectors/" + connectorKey + "/health", { method: "POST", body: {} }), 200);
  console.log("CMS configuration, activation and connector health verified");
  const abilities = check(await call("/v1/abilities/definitions"), 200);
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.newsletter.")).length, 1);
  async function newsletter(path, { body, token, status = 200 } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, {
      method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    const data = (response.headers.get("content-type") ?? "").startsWith("application/json")
      ? await response.json() : await response.text();
    assert.equal(response.status, status, data.error);
    return data;
  }
  assert.match(await newsletter("/subscribe"), /Send confirmation/u);
  const sample = { email: "fixture-reader@example.test", segment: "general", consent: true };
  await newsletter("/subscribe", { body: sample, status: 202 });
  await newsletter("/subscribe", { body: sample, status: 202 });
  await newsletter("/v1/subscribers", { status: 401 });
  await newsletter("/v1/subscribers?segment=general&segment=all", { token: adminBearer, status: 400 });
  await newsletter("/v1/subscribers?offset=0x0", { token: adminBearer, status: 400 });
  await newsletter("/v1/work", { body: {}, token: adminBearer });
  assert.equal(sandbox.length, 1);
  const token = (message) => new URL(message.text.match(/https:[^\s]+/u)[0]).searchParams.get("token");
  const confirmation = token(sandbox[0]);
  const confirmationForm = await newsletter("/confirm?" + new URLSearchParams({ token: confirmation }));
  assert.match(confirmationForm, /Confirm your subscription/u);
  const emptyCount = check(await call("/v1/abilities/plugin-newsletter/newsletter-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.equal(emptyCount.result.active, 0);
  await newsletter("/confirm", { body: { token: confirmation } });
  const counts = check(await call("/v1/abilities/plugin-newsletter/newsletter-status/run", { method: "POST", body: { input: {} } }), 200);
  assert.equal(counts.result.active, 1);
  const created = await newsletter("/v1/campaigns", { body: { subject: "Fixture issue", body: "A sandbox campaign.", segment: "general" },
    token: adminBearer, status: 201 });
  const inventoryPath = "/v1/campaigns?segment=general&state=draft";
  await newsletter(inventoryPath, { status: 401 });
  const inventory = await newsletter(inventoryPath, { token: adminBearer });
  assert.deepEqual(inventory.items.map(row => row.id), [created.id]);
  assert.ok(!Object.hasOwn(inventory.items[0], "body"));
  const previewPath = "/v1/campaigns/" + created.id + "/preview";
  await newsletter(previewPath, { status: 401 });
  assert.deepEqual(await newsletter(previewPath, { token: adminBearer }), {
    id: created.id, subject: "Fixture issue", body: "A sandbox campaign.", segment: "general", eligible: 1,
  });
  assert.deepEqual((await newsletter("/v1/campaigns/" + created.id, { token: adminBearer })).deliveries, {});
  await newsletter("/v1/campaigns/" + created.id + "/schedule",
    { body: { at: new Date(Date.now() + 100).toISOString() }, token: adminBearer });
  await setTimeout(150);
  await newsletter("/v1/work", { body: {}, token: adminBearer });
  assert.equal(sandbox.length, 2);
  assert.match(sandbox[1].text, /A sandbox campaign/u);
  const report = await newsletter("/v1/campaigns/" + created.id, { token: adminBearer });
  assert.deepEqual(report.deliveries, { accepted: 1 });
  assert.deepEqual(report.provider_outcomes, { delivered: 0, bounced: 0 });
  const reportPath = "/v1/campaigns/" + created.id;
  await newsletter(reportPath, { status: 401 });
  const accepted = sandbox[1];
  const at = Date.now();
  const delivered = outcome(accepted.id, accepted.to[0], at);
  const retryId = "msg_fixture_redelivery";
  await webhook(delivered, { corrupt: true, expected: 401 });
  await webhook(delivered, { offset: -310, expected: 401 });
  await webhook(outcome(accepted.id, "unrelated@example.test", at));
  await webhook(outcome(randomUUID(), accepted.to[0], at));
  assert.deepEqual((await newsletter(reportPath, { token: adminBearer })).provider_outcomes, { delivered: 0, bounced: 0 });
  await webhook(delivered, { id: retryId });
  await webhook(delivered, { id: retryId });
  await webhook(delivered);
  assert.deepEqual((await newsletter(reportPath, { token: adminBearer })).provider_outcomes, { delivered: 1, bounced: 0 });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  await webhook(outcome(accepted.id, accepted.to[0], at + 1, "email.bounced"));
  await webhook(delivered, { id: retryId });
  await webhook(outcome(accepted.id, accepted.to[0], at + 2, "email.opened"));
  const bounced = await newsletter(reportPath, { token: adminBearer });
  assert.deepEqual(bounced.provider_outcomes, { delivered: 0, bounced: 1 });
  assert.deepEqual(bounced.deliveries, { accepted: 1 });
  assert.doesNotMatch(JSON.stringify(bounced), /example\.test|Private|email_id/u);
  await newsletter("/subscribe", { body: sample, status: 404 });
  await newsletter("/v1/work", { body: {}, token: adminBearer, status: 409 });
  await newsletter("/unsubscribe", { body: { token: token(sandbox[1]) } });
  console.log("CMS confirmation, scheduling, signed Resend outcomes, replay, reordered events, deactivation and unsubscribe verified with no external calls");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
