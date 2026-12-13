import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createFormsServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p15-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const reportingBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createFormsServer({
  origin, adminBearer, reportingBearer, databasePath: join(dir, "forms.sqlite"),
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
    CMS_PLUGIN_FORMS_BUILDER_BEARER: reportingBearer,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let spawnError;
cms.once("error", (error) => { spawnError = error; });
let output = "";
for (const stream of [cms.stderr, cms.stdout]) stream.on("data", (chunk) => {
  output = (output + chunk.toString()).slice(-4_000);
});

async function call(path, { method = "GET", body, token = bootstrapBearer, base = origin, headers = {} } = {}) {
  const response = await fetch(base + path, {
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.forms_builder.")).length, 2);
  const summaryPath = "/v1/abilities/plugin-forms_builder/forms-summary/run";
  const overviewPath = "/v1/abilities/plugin-forms_builder/forms-overview/run";
  check(await call(summaryPath, { method: "POST", body: { input: {} }, token: null }), 401);
  check(await call(overviewPath, { method: "POST", body: { input: {} }, token: null }), 401);
  const summary = check(await call(summaryPath, { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(summary.result, { forms: 0, pending: 0 });
  const connectorCall = (path, options) => call(path, { token: adminBearer, base: connectorOrigin, ...options });
  const definition = { label: "Fixture", published: true,
    fields: [{ key: "email", label: "Email", type: "email", required: true }] };
  for (const [key, published] of [["live-form", true], ["draft-form", false]]) {
    const saved = await connectorCall("/v1/admin/forms", {
      method: "POST", body: { key, revision: 0, definition: { ...definition, published } },
    });
    assert.equal(saved.status, 200);
  }
  assert.equal((await connectorCall("/v1/forms/live-form/submissions", {
    method: "POST", token: null, headers: { origin },
    body: { revision: 1, website: "", values: { email: "private-fixture@example.test" } },
  })).status, 202);
  assert.equal((await connectorCall("/v1/admin/inbox", { token: reportingBearer })).status, 401);
  const expected = { items: [
    { key: "draft-form", revision: 1, published: false, submissions: 0, pending: 0, notification_failures: 0 },
    { key: "live-form", revision: 1, published: true, submissions: 1, pending: 1, notification_failures: 0 },
  ] };
  const overview = check(await call(overviewPath, { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(overview.result, expected);
  const { stdout } = await promisify(execFile)(process.execPath, [join(packageRoot, "src/cli.mjs"), "overview"], {
    env: { ...process.env, FORMS_URL: connectorOrigin, FORMS_REPORTING_BEARER: reportingBearer },
  });
  assert.deepEqual(JSON.parse(stdout), expected);
  console.log("Permission-gated aggregate Forms Builder Abilities and scoped reporting CLI verified");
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
