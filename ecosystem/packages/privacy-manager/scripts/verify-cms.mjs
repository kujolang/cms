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
import { createPrivacyServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p45-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
let privacyTime = Date.UTC(2026, 11, 9);
const connector = createPrivacyServer({ cmsOrigin: origin, statusBearer: adminBearer,
  retentionSecret: secret(), databasePath: join(dir, "privacy.sqlite"), now: () => privacyTime });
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
    CMS_PLUGIN_PRIVACY_MANAGER_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.privacy_manager.")).length, 1);
  async function person(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    return check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201).session.token;
  }
  const subject = await person("fixture-privacy-subject", "subscriber");
  const outsider = await person("fixture-privacy-outsider", "subscriber");
  const manager = await person("fixture-privacy-manager", "super_admin");
  async function privacy(path, { body, token, method = body ? "POST" : "GET", status = 200 } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, { method, headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000) });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return { headers: response.headers, data };
  }
  const policy = JSON.parse(await readFile(join(packageRoot, "examples/policy.json"), "utf8"));
  assert.equal((await privacy("/v1/policy")).data.version, 0);
  await privacy("/v1/policy", { body: policy, token: subject, status: 403 });
  await privacy("/v1/policy", { body: policy, token: manager, status: 201 });
  const consent = await privacy("/v1/consent", { token: subject, body: {
    expected_policy: 1, expected_revision: 0, grants: ["usage_metrics"],
  } });
  assert.deepEqual((await privacy("/v1/consent", { token: subject })).data.effective, ["usage_metrics"]);
  await privacy("/v1/consent", { token: subject, body: { expected_policy: 1, expected_revision: 0, grants: [] }, status: 409 });

  const opened = await privacy("/v1/requests", { token: subject, body: { kind: "export" }, status: 201 });
  const requestPath = "/v1/requests/" + opened.data.request.id;
  await privacy(requestPath, { token: outsider, status: 404 });
  await privacy(requestPath + "/export", { token: subject, method: "POST", status: 409 });
  await privacy(requestPath + "/decision", { token: manager, body: { expected_version: 1, decision: "approve" } });
  const queue = await privacy("/v1/requests?all=true&kind=export&state=approved", { token: manager });
  assert.deepEqual(queue.data.requests.map(row => row.id), [opened.data.request.id]);
  assert.equal(queue.data.next_offset, null);
  await privacy("/v1/requests?all=true&kind=export&state=approved", { token: outsider, status: 403 });
  assert.deepEqual((await privacy("/v1/requests?kind=export&state=approved", { token: outsider })).data.requests, []);
  await privacy("/v1/requests?state=approved&state=denied",{token:manager,status:400});
  await privacy("/v1/requests?limit=1e1",{token:manager,status:400});
  await privacy("/v1/requests/overview?all=yes",{token:manager,status:400});
  await privacy("/v1/admin/audit?offset=0&offset=1",{token:manager,status:400});
  await privacy(requestPath + "/export", { token: manager, method: "POST", status: 404 });
  const exported = await privacy(requestPath + "/export", { token: subject, method: "POST" });
  assert.match(exported.headers.get("content-disposition"), /attachment/u);
  assert.equal(exported.data.subject.email, "fixture-privacy-subject@example.test");
  assert.equal(exported.data.consents[0].revision, consent.data.revision);
  assert.equal(Object.hasOwn(exported.data.subject, "permissions"), false);
  assert.equal(Object.hasOwn(exported.data.subject, "password_hash"), false);

  const deletion = await privacy("/v1/requests", { token: subject, body: { kind: "deletion" }, status: 201 });
  const deletionPath = "/v1/requests/" + deletion.data.request.id;
  await privacy("/v1/admin/audit", { token: subject, status: 403 });
  const counts = check(await call("/v1/abilities/plugin-privacy_manager/privacy-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(counts.result, { pending: 1, approved: 0 });
  await privacy(deletionPath + "/decision", { token: manager, body: { expected_version: 1, decision: "approve" } });
  await privacy(deletionPath + "/erase", { token: manager, body: { expected_version: 2, apply: false }, status: 400 });
  const erased = await privacy(deletionPath + "/erase", { token: manager, body: { expected_version: 2, apply: true } });
  assert.equal(erased.data.scope, "privacy_manager.consent");
  assert.equal(erased.data.external_state, "not_evaluated");
  assert.equal(erased.data.erased, 1);
  assert.deepEqual((await privacy("/v1/consent", { token: subject })).data.effective, []);
  assert.equal((await privacy(deletionPath + "/erase", { token: manager, body: { expected_version: 2, apply: true } })).data.reused, true);

  privacyTime += 400 * 86_400_000;
  const plan = await privacy("/v1/admin/retention", { token: manager, body: { expected_policy: 1 } });
  assert.equal(plan.data.counts.requests, 2);
  await privacy("/v1/admin/retention", { token: manager, body: { expected_policy: 1, signature: plan.data.signature, apply: true } });
  assert.equal((await privacy("/v1/requests", { token: subject })).data.requests.length, 0);
  const audit = await privacy("/v1/admin/audit", { token: manager });
  assert.equal(audit.data.events.at(0).action, "retention.applied");
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  await privacy("/v1/consent", { token: subject, body: { expected_policy: 1, expected_revision: 0, grants: ["usage_metrics"] }, status: 404 });
  await privacy("/v1/consent", { token: subject, body: { expected_policy: 1, expected_revision: 0, grants: [] } });
  console.log("Authenticated consent, agent status, separate review, private export, scoped erasure, signed retention and deactivation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
