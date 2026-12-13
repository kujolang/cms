import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createSubscriptionsServer } from "../src/server.mjs";
import { plans, stripeKey, webhookSecret } from "../fixtures/stripe.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p24-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createSubscriptionsServer({
  siteUrl: origin, adminBearer, databasePath: join(dir, "subscriptions.sqlite"), plans, stripeKey, webhookSecret,
  membershipsOrigin: "http://127.0.0.1:4331", membershipsBearer: secret(),
  stripeFetch: () => { throw new Error("CMS discovery must never contact Stripe."); },
  membershipsFetch: () => { throw new Error("CMS discovery must never write membership entitlements."); },
});
connector.server.listen(0, "127.0.0.1");
await once(connector.server, "listening");
const connectorOrigin = "http://127.0.0.1:" + connector.server.address().port;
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
    CMS_PLUGIN_SUBSCRIPTIONS_BEARER: adminBearer,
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
  const installed = check(await call("/v1/extensions/packages/upload", { method: "POST", body: { data_base64: zip.toString("base64"), expected_sha256: release.sha256, expected_kind: "plugin" } }), 200);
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.subscriptions.")).length, 1);
  const summaryPath = "/v1/abilities/plugin-subscriptions/subscriptions-summary/run";
  check(await call(summaryPath, { method: "POST", body: { input: {} }, token: null }), 401);
  const summary = check(await call(summaryPath, { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(summary.result, { subscriptions: 0, active: 0, past_due: 0, pending_delivery: 0 });
  console.log("Permission-gated aggregate Subscriptions Ability verified");
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  const after = check(await call("/v1/extensions/catalog", { token: null }), 200);
  assert.ok(!after.plugins.some((item) => item.manifest.key === manifest.key));
  assert.equal((await fetch(connectorOrigin + "/health")).status, 200);
  console.log("CMS deactivation removed the discovery record while the standalone service remained available");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await connector.close();
  await rm(dir, { recursive: true, force: true });
}
