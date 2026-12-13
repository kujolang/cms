import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createAutomationServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p47-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const hookSecret = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createAutomationServer({
  cmsOrigin: origin, cmsBearer: bootstrapBearer, statusBearer: adminBearer, hookSecret, autoProcess: false,
  databasePath: join(dir, "automation.sqlite"),
  ruleSource: JSON.parse(await readFile(join(packageRoot, "fixtures/rules.json"), "utf8")),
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
    CMS_PLUGIN_HOOK_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_AUTOMATION_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.automation.")).length, 1);
  const summaryPath = "/v1/abilities/plugin-automation/automation-summary/run";
  check(await call(summaryPath, { method: "POST", body: { input: {} }, token: null }), 401);
  const summary = check(await call(summaryPath, { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(summary.result, { queued: 0, pending_approval: 0, completed: 0, failed: 0 });
  console.log("Permission-gated aggregate Automation Ability verified");
  // CMS deliberately denies loopback hook registration. Seed only the disposable
  // fixture database as the CMS webhook integration suite does.
  const db = new DatabaseSync(join(dir, "cms.sqlite"));
  try {
    const insert = db.prepare("INSERT INTO plugin_hooks (plugin_id,hook_name,handler_url,shared_secret,enabled,created_at,updated_at) VALUES (?,?,?,?,1,?,?)");
    const at = String(Math.floor(Date.now() / 1000));
    for (const name of ["entry.created", "entry.updated", "entry.published"]) {
      insert.run(plugin.id, name, connectorOrigin + "/webhooks/cms", hookSecret, at, at);
    }
  } finally { db.close(); }
  const operator = check(await call("/v1/users", { method: "POST", body: {
    username: "automation-fixture-operator", email: "automation-fixture@example.test", display_name: "Automation Fixture",
    role_key: "super_admin", status: "active", password_hash: secret(), password_salt: secret(),
  } }), 201);
  const token = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: operator.id } }), 201).session.token;
  const model = await call("/v1/content-types", { method: "POST", body: {
    type_key: "post", label: "Posts", singular_label: "Post",
  } });
  assert.ok([201, 409].includes(model.status), JSON.stringify(model.body));
  const entry = check(await call("/v1/entries", { method: "POST", body: {
    title: "Fixture automation draft", slug: "fixture-automation-draft", content_type_key: "post", body: "Fictional draft.",
    status: "draft", meta: { preserved: "fixture" },
  } }), 201);
  const entryId = entry.id ?? entry.entry?.id;
  assert.ok(Number.isInteger(entryId), JSON.stringify(entry));
  const precisionDb = new DatabaseSync(join(dir, "cms.sqlite"));
  try {
    precisionDb.prepare("UPDATE entries SET meta_json=? WHERE id=?").run('{"preserved":"fixture","exact":9007199254740993}', entryId);
  } finally { precisionDb.close(); }
  const job = (script) => promisify(execFile)("bash", [script], { cwd: root, encoding: "utf8", timeout: 12_000,
    env: { ...process.env, CMS_DB_PATH: join(dir, "cms.sqlite"), CMS_PLUGIN_HOOK_ALLOW_PRIVATE: "true",
      CMS_PLUGIN_HOOK_ALLOW_HTTP: "true" } });
  const sendJobs = async () => {
    await job("scripts/enqueue-webhook-outbox.sh");
    return (await job("scripts/process-webhook-outbox.sh")).stdout;
  };
  assert.match(await sendJobs(), /delivered/u);
  async function automation(path, body, status = 200) {
    const response = await fetch(connectorOrigin + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, ...(body && { "content-type": "application/json" }) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const reviewed = (await automation("/v1/admin/process", {})).processed;
  assert.equal(reviewed.state, "awaiting_approval");
  assert.equal(reviewed.entry_id, entryId);
  let current = check(await call("/v1/entries/" + entryId), 200);
  assert.equal(JSON.parse(current.meta_json).kujo_automation_review, undefined);
  assert.match(current.meta_json, /"exact"\s*:\s*9007199254740993/u);
  await automation("/v1/admin/runs/" + reviewed.id + "/decision", { decision: "approve", expected_version: reviewed.version });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await automation("/v1/admin/process", {})).processed, null);
  assert.equal((await automation("/v1/admin/runs/" + reviewed.id)).state, "approved");
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "active" } }), 200);
  assert.equal((await automation("/v1/admin/process", {})).processed.state, "completed");
  current = check(await call("/v1/entries/" + entryId), 200);
  assert.equal(JSON.parse(current.meta_json).kujo_automation_review.run_id, reviewed.id);
  assert.equal(JSON.parse(current.meta_json).preserved, "fixture");
  assert.match(current.meta_json, /"exact"\s*:\s*9007199254740993/u);
  assert.match(await sendJobs(), /delivered/u);
  assert.equal((await automation("/v1/admin/process", {})).processed.state, "skipped");
  assert.equal((await automation("/v1/admin/process", {})).processed, null);
  check(await call("/v1/entries", { method: "POST", body: {
    title: "Fixture published review", slug: "fixture-published-review", content_type_key: "post",
    body: "Fictional published article.", status: "published",
  } }), 201);
  assert.match(await sendJobs(), /delivered/u);
  const published = (await automation("/v1/admin/process", {})).processed;
  assert.equal(published.trigger, "entry.published");
  assert.equal(published.state, "completed");
  assert.equal((await automation("/v1/admin/process", {})).processed, null);
  const secondDraft = check(await call("/v1/entries", { method: "POST", body: {
    title: "Second fixture draft", slug: "fixture-second-draft", content_type_key: "post", body: "Before review.", status: "draft",
  } }), 201);
  const secondId = secondDraft.id ?? secondDraft.entry?.id;
  assert.match(await sendJobs(), /delivered/u);
  const pending = (await automation("/v1/admin/process", {})).processed;
  assert.equal(pending.state, "awaiting_approval");
  await automation("/v1/admin/runs/" + pending.id + "/decision", { decision: "approve", expected_version: pending.version });
  const secondDb = new DatabaseSync(join(dir, "cms.sqlite"));
  try {
    // Force the collision deterministically, independently of the host clock speed.
    secondDb.prepare("UPDATE entries SET body=? WHERE id=?").run("Edited under the same CMS timestamp.", secondId);
  } finally { secondDb.close(); }
  assert.equal((await automation("/v1/admin/process", {})).processed.state, "failed");
  const unmarked = check(await call("/v1/entries/" + secondId), 200);
  assert.equal(JSON.parse(unmarked.meta_json).kujo_automation_review, undefined);
  console.log("Actual CMS creation, update and publication delivery, operator approval, atomic draft metadata, and generated-event loop suppression verified");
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
