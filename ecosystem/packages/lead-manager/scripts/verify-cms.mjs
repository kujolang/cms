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
import { createLeadServer } from "../src/server.mjs";
import { pathToFileURL } from "node:url";
const dir = await mkdtemp(join(tmpdir(), "kujo-p35-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const crmPackage = join(root, "ecosystem/packages/crm");
const { createCrmServer } = await import(pathToFileURL(join(crmPackage, "src/server.mjs")).href);
const ingestBearer = secret();
const formsBearer = secret();
const crmStatus = secret();
const crmConnector = createCrmServer({ cmsOrigin: origin, statusBearer: crmStatus, ingestBearer,
  receiptSecret: secret(), databasePath: join(dir, "crm.sqlite") });
crmConnector.listen(0, "127.0.0.1");
await once(crmConnector, "listening");
const crmOrigin = "http://127.0.0.1:" + crmConnector.address().port;
const connector = createLeadServer({ cmsOrigin: origin, crmOrigin, publicOrigin: "https://leads.example.test",
  statusBearer: adminBearer, crmBearer: ingestBearer, formsBearer, receiptSecret: secret(), databasePath: join(dir, "leads.sqlite") });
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
    CMS_PLUGIN_CRM_BEARER: crmStatus,
    CMS_PLUGIN_LEAD_MANAGER_BEARER: adminBearer,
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
  const crmRelease = JSON.parse(await readFile(join(crmPackage, "dist/release.json"), "utf8"));
  const crmZip = await readFile(join(crmPackage, "dist", crmRelease.artifact));
  const crmInstalled = check(await call("/v1/extensions/packages/upload", { method: "POST", body: {
    data_base64: crmZip.toString("base64"), expected_sha256: crmRelease.sha256, expected_kind: "plugin",
  } }), 200);
  check(await call("/v1/plugins/" + crmInstalled.extension.id, { method: "PATCH", body: { status: "active" } }), 200);
  const abilities = check(await call("/v1/abilities/definitions"), 200);
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.lead_manager.")).length, 1);

  async function user(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      email: name + "@example.test", display_name: name, username: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const identity = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: identity.session.token };
  }
  const owner = await user("fixture-leads-owner", "super_admin");
  const outsider = await user("fixture-leads-outsider", "editor");
  async function request(path, { method = "GET", body, token, status = 200, base = connectorOrigin } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000) });
    const value = (response.headers.get("content-type") ?? "").startsWith("application/json")
      ? await response.json() : await response.text();
    assert.equal(response.status, status, value.error);
    return value;
  }

  const form = await request("/contact");
  assert.match(form, /Request a callback/u);
  const input = { request_id: "59526aa2-b03a-490f-9d0e-12192533c11f", name: "Fixture lead",
    email: "lead@example.test", consent: true, consent_version: "fixture_v1", source: "fixture_form", message: "Call me about a listing." };
  const submit = (payload, status = 200) => request("/v1/integrations/forms", {
    method: "POST", token: formsBearer, body: payload, status,
  });
  const first = await submit(input);
  assert.equal((await submit(input)).reused, true);
  await submit({ ...input, message: "Different message" }, 409);
  await request("/contact", { method: "POST", status: 202, body: {
    request_id: "50a3a3ff-756f-4fb0-9b5f-b6e965c87b66", name: "Another name", email: input.email,
    message: "Follow-up inquiry", consent: true,
  } });
  const contacts = await request("/v1/contacts", { base: crmOrigin, token: owner.token });
  assert.equal(contacts.contacts.length, 1);
  assert.equal(contacts.contacts[0].id, first.contact_id);
  assert.equal(contacts.contacts[0].name, input.name);
  await request("/v1/leads", { status: 401 });
  await request("/v1/leads", { token: outsider.token, status: 403 });
  const result = await request("/v1/leads/" + first.lead_id, { token: owner.token });
  const qualified = await request("/v1/leads/" + first.lead_id, { method: "PATCH", token: owner.token,
    body: { expected_version: result.lead.version, state: "qualified", owner_id: owner.id,
      follow_up: new Date(Date.now() - 1000).toISOString(), note: "Follow up with the fixture lead." } });
  assert.equal(qualified.state, "qualified");
  const due = await request("/v1/leads?due=true", { token: owner.token });
  assert.equal(due.leads.at(0).id, first.lead_id);
  const aggregate = check(await call("/v1/abilities/plugin-lead_manager/leads-status/run", { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(aggregate.result, { leads: 2, due: 1 });

  const retry = { ...input, request_id: "09640dff-f83a-49b6-a66b-901b49334ac4", email: "retry@example.test" };
  check(await call("/v1/plugins/" + crmInstalled.extension.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  await submit(retry, 503);
  const pending = await request("/v1/leads?state=receiving", { token: owner.token });
  assert.equal(pending.leads.at(0).contact_id, null);
  check(await call("/v1/plugins/" + crmInstalled.extension.id, { method: "PATCH", body: { status: "active" } }), 200);
  assert.equal((await submit(retry)).lead_id, pending.leads.at(0).id);
  console.log("Two installed CMS connectors verified private lead capture, CRM deduplication, permissions, qualification, follow-up and retry recovery");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await Promise.all([new Promise((done) => connector.close(done)), new Promise((done) => crmConnector.close(done))]);
  await rm(dir, { recursive: true, force: true });
}
