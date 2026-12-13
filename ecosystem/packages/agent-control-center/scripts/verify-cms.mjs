import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createAgentControlServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p50-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const automationBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
let connector, connectorOrigin, automation;
const automationPackage = process.env.AUTOMATION_PACKAGE;
if (!automationPackage) throw new Error("Set AUTOMATION_PACKAGE to a verified Automation package folder with its dist ZIP.");
const automationRoot = resolve(automationPackage);
const { createAutomationServer } = await import(pathToFileURL(join(automationRoot, "src/server.mjs")).href);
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
    CMS_PLUGIN_AGENT_CONTROL_CENTER_BEARER: adminBearer,
    CMS_PLUGIN_AUTOMATION_BEARER: automationBearer,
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
  async function person(name) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: "super_admin", status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const session = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: session.session.token };
  }
  const actor = await person("fixture-agent-operator");
  const outsider = await person("fixture-agent-outsider");
  const entryType = await call("/v1/content-types", { method: "POST", body: {
    type_key: "post", label: "Posts", singular_label: "Post",
  } });
  assert.ok([201, 409].includes(entryType.status));
  const entry = check(await call("/v1/entries", { method: "POST", body: {
    title: "Fixture editorial plan", slug: "fixture-editorial-plan", body: "Fictional draft", content_type_key: "post",
    status: "draft",
  } }), 201);
  const entryId = entry.id ?? entry.entry?.id;
  const invocation = "cms-" + randomUUID();
  const pendingInvocation = "cms-" + randomUUID();
  const registrySource = JSON.parse(await readFile(join(packageRoot, "fixtures/registry.json"), "utf8"));
  Object.assign(registrySource.assignments[0], { entry_id: entryId, operators: [actor.id],
    approvals: [
      { ability: "seo/update-entry", invocation_id: invocation, review: "Reviewed only the fixture SEO description." },
      { ability: "seo/update-entry", invocation_id: pendingInvocation, review: "Reviewed the separate reactivation fixture." },
    ] });
  connector = createAgentControlServer({ siteUrl: origin, cmsOrigin: origin, statusBearer: adminBearer, registrySource });
  connector.listen(0, "127.0.0.1");
  await once(connector, "listening");
  connectorOrigin = "http://127.0.0.1:" + connector.address().port;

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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.agent_control_center.")).length, 1);
  const summaryPath = "/v1/abilities/plugin-agent_control_center/agents-summary/run";
  check(await call(summaryPath, { method: "POST", body: { input: {} }, token: null }), 401);
  const summary = check(await call(summaryPath, { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(summary.result, { agents: 1, assignments: 1, evidence_references: 0 });
  console.log("Permission-gated aggregate Agent Control Center Ability verified");
  // Install the separately packaged Automation connector through the native CMS path.
  automation = createAutomationServer({
    cmsOrigin: origin, cmsBearer: bootstrapBearer, statusBearer: automationBearer, hookSecret: secret(), autoProcess: false,
    databasePath: join(dir, "automation.sqlite"),
    ruleSource: JSON.parse(await readFile(join(automationRoot, "fixtures/rules.json"), "utf8")),
  });
  automation.server.listen(0, "127.0.0.1");
  await once(automation.server, "listening");
  const automationOrigin = "http://127.0.0.1:" + automation.server.address().port;
  const releaseAutomation = JSON.parse(await readFile(join(automationRoot, "dist/release.json"), "utf8"));
  const automationZip = await readFile(join(automationRoot, "dist", releaseAutomation.artifact));
  check(await call("/v1/extensions/packages/upload", { method: "POST", body: {
    data_base64: automationZip.toString("base64"), expected_sha256: releaseAutomation.sha256, expected_kind: "plugin",
  } }), 200);
  const installedAutomation = check(await call("/v1/plugins"), 200).items.find((item) => item.plugin_key === "automation");
  const automationConfig = JSON.parse(installedAutomation.config_json);
  check(await call("/v1/plugins/" + installedAutomation.id, { method: "PATCH", body: {
    config: { ...automationConfig, settings: { ...automationConfig.settings, service_url: automationOrigin } }, status: "active",
  } }), 200);
  const path = "/v1/admin/assignments/editorial-review";
  async function control(route, { token = actor.token, body, status = 200 } = {}) {
    const response = await fetch(connectorOrigin + route, {
      method: body ? "POST" : "GET", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + token, ...(body && { "content-type": "application/json" }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  await control(path, { token: outsider.token, status: 404 });
  const detail = await control(path);
  assert.equal(detail.entry_id, entryId);
  assert.ok(detail.capabilities.every((co) => co.enabled), JSON.stringify(detail.capabilities));
  const observed = await control(path + "/automation");
  assert.equal(observed.receipt.status, "succeeded");
  assert.equal(observed.counts.pending_approval, 0);

  const seoInput = { entry_id: entryId, changes: { description: "A reviewed fixture SEO description." } };
  const headers = { "x-cms-session": actor.token, "idempotency-key": randomUUID() };
  const nativePath = "/v1/abilities/seo/update-entry/run";
  const denied = await call(nativePath, { method: "POST", token: null, headers, body: { input: seoInput, invocation_id: invocation } });
  check(denied, 409);
  assert.equal(denied.body.error.details.receipt.status, "approval_required");
  const approved = await control(path + "/approvals", { body: { invocation_id: invocation, decision: "approve" }, status: 201 });
  await control(path + "/approvals", { body: { invocation_id: invocation, decision: "approve" }, status: 409 });
  const completed = check(await call(nativePath, { method: "POST", token: null, headers,
    body: { input: seoInput, invocation_id: invocation, approval_id: approved.approval_id } }), 200);
  assert.equal(completed.receipt.status, "succeeded");
  assert.equal(completed.result.seo.description, seoInput.changes.description);
  console.log("Real CMS assignment isolation, Automation pair, native approval issuance and exact bound SEO completion verified");

  const pendingInput = { entry_id: entryId, changes: { description: "A separately reviewed fixture for reactivation." } };
  const pendingHeaders = { ...headers, "idempotency-key": randomUUID() };
  const pendingRequest = { input: pendingInput, invocation_id: pendingInvocation };
  const pending = await call(nativePath, { method: "POST", token: null, headers: pendingHeaders, body: pendingRequest });
  check(pending, 409);
  assert.equal(pending.body.error.details.receipt.status, "approval_required");
  const decision = { invocation_id: pendingInvocation, decision: "approve" };
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  const after = check(await call("/v1/extensions/catalog", { token: null }), 200);
  assert.ok(!after.plugins.some((item) => item.manifest.key === manifest.key));
  assert.deepEqual(await control("/health"), { ready: true });
  await control("/v1/admin/assignments", { status: 404 });
  await control(path, { status: 404 });
  await control(path + "/evidence", { status: 404 });
  await control(path + "/automation", { status: 404 });
  await control(path + "/approvals", { body: decision, status: 404 });

  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "active" } }), 200);
  assert.deepEqual(await control(path), detail);
  assert.deepEqual(await control(path + "/evidence"), { items: [] });
  const restored = await control(path + "/approvals", { body: decision, status: 201 });
  const resumed = check(await call(nativePath, { method: "POST", token: null, headers: pendingHeaders,
    body: { ...pendingRequest, approval_id: restored.approval_id } }), 200);
  assert.equal(resumed.receipt.status, "succeeded");
  assert.equal(resumed.result.seo.description, pendingInput.changes.description);
  console.log("CMS deactivation blocked operator visibility and a pending approval. Reactivation restored both.");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await automation?.close();
  if (connector) await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
