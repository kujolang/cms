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
import { createCrmServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p34-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const ingestBearer = secret();
const connector = createCrmServer({ cmsOrigin: origin, statusBearer: adminBearer, ingestBearer,
  receiptSecret: secret(), databasePath: join(dir, "crm.sqlite") });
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
    CMS_PLUGIN_CRM_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.crm.")).length, 1);
  async function user(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      email: name + "@example.test", display_name: name, username: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const identity = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: identity.session.token };
  }
  const owner = await user("fixture-crm-owner", "super_admin");
  const outsider = await user("fixture-crm-outsider", "editor");
  async function crm(path, { method = "GET", body, token, status = 200 } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  }
  const input = { event_id: "50a3a3ff-756f-4fb0-9b5f-b6e965c87b66", email: "test@example.test", name: "Fixture Contact",
    consent: true, consent_version: "fixture_v1" };
  await crm("/v1/contacts", { status: 401 });
  await crm("/v1/contacts", { token: outsider.token, status: 403 });
  await crm("/v1/integrations/intake", { method: "POST", body: input, token: owner.token, status: 401 });
  const first = await crm("/v1/integrations/intake", { method: "POST", body: input, token: ingestBearer });
  const repeated = await crm("/v1/integrations/intake", { method: "POST", body: input, token: ingestBearer });
  assert.deepEqual(repeated, { contact_id: first.contact_id, reused: true });
  await crm("/v1/integrations/intake", { method: "POST", body: { ...input, name: "Changed" }, token: ingestBearer, status: 409 });
  await crm("/v1/contacts/" + first.contact_id, { token: ingestBearer, status: 401 });
  const organization = await crm("/v1/organizations", { method: "POST", body: { name: "Fixture organization" }, token: owner.token, status: 201 });
  const updated = await crm("/v1/contacts/" + first.contact_id, { method: "PATCH", token: owner.token,
    body: { owner_id: owner.id, organization_id: organization.id, expected_version: 1, tags: ["fixture"] } });
  const activity = await crm("/v1/contacts/" + first.contact_id + "/activity", { method: "POST", token: owner.token, status: 201,
    body: { expected_version: updated.version, kind: "call", details: "Fixture contact requested a callback." } });
  assert.equal(activity.version, 3);
  const listed = await crm("/v1/contacts?tag=fixture", { token: owner.token });
  assert.equal(listed.contacts.at(0).id, first.contact_id);
  const details = await crm("/v1/contacts/" + first.contact_id, { token: owner.token });
  assert.equal(details.actions.at(0).kind, "call");
  const result = check(await call("/v1/abilities/plugin-crm/crm-status/run", { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(result.result, { contacts: 1, organizations: 1 });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  await crm("/v1/integrations/intake", { method: "POST", body: input, token: ingestBearer, status: 404 });
  console.log("CMS sessions, CRM permissions, protected idempotent intake, organization, ownership, activity and status verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
