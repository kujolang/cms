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
import { createMembershipServer } from "../src/server.mjs";
import { createMembershipClient } from "../src/client.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p23-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const bridgeBearer = secret();
let membershipTime = Date.UTC(2026, 11, 9, 10);
const connector = createMembershipServer({ cmsOrigin: origin, statusBearer: adminBearer,
  subscriptionsBearer: bridgeBearer, subscriptionTiers: ["gold", "silver"],
  databasePath: join(dir, "memberships.sqlite"), now: () => membershipTime });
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
    CMS_PLUGIN_MEMBERSHIPS_BEARER: adminBearer,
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
  const upload = { data_base64: zip.toString("base64"), expected_kind: "plugin" };
  const mismatched = await call("/v1/extensions/packages/upload", {
    method: "POST", body: { ...upload, expected_sha256: "0".repeat(64) },
  });
  check(mismatched, 422);
  assert.equal(mismatched.body.error.code, "package_digest_mismatch");
  const installed = check(await call("/v1/extensions/packages/upload",
    { method: "POST", body: { ...upload, expected_sha256: release.sha256 } }), 200);
  assert.equal(installed.kind, "plugin");
  assert.equal(installed.package.sha256, release.sha256);
  console.log("CMS rejected mismatched digest and installed the SHA-256-pinned ZIP");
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.memberships.")).length, 1);
  async function person(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const session = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: session.session.token };
  }
  const manager = await person("fixture-memberships-manager", "super_admin");
  const member = await person("fixture-memberships-member", "subscriber");
  const other = await person("fixture-memberships-other", "subscriber");

  async function membership(path, { body, token, status = 200, method = body ? "POST" : "GET" } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, { method, headers,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return { headers: response.headers, data };
  }
  const seed = JSON.parse(await readFile(join(packageRoot, "examples/tiers.json"), "utf8"));
  for (const item of seed) await membership("/v1/admin/tiers", { body: item, token: manager.token });
  assert.deepEqual((await membership("/v1/tiers")).data.tiers.map((item) => item.key), ["bronze", "silver", "gold", "platinum"]);
  const confidential = { key: "fixture-reading", title: "Members' handbook", summary: "Private",
    body: "Fictitious private member content", active: true, expected_version: 0, rule: { mode: "minimum_rank", rank: 3 } };
  await membership("/v1/admin/resources", { token: manager.token, body: confidential });
  const inventory = await membership("/v1/admin/resources", { token: manager.token });
  await membership("/v1/admin/resources?offset=0x0", { token: manager.token, status: 400 });
  await membership("/v1/admin/grants?subject=1&subject=2", { token: manager.token, status: 400 });
  assert.deepEqual(inventory.data.resources.map(row => [row.key, row.version]), [[confidential.key, 1]]);
  assert.ok(!JSON.stringify(inventory.data).includes(confidential.body));
  await membership("/v1/admin/resources", { token: member.token, status: 403 });
  const filtered = await membership("/v1/admin/resources?active=true&mode=minimum_rank&maximum_rank=3&q=handbook", { token: manager.token });
  assert.deepEqual(filtered.data.resources.map(row => row.key), [confidential.key]);

  const date = (milliseconds) => new Date(milliseconds).toISOString();
  const grant = { subject: member.id, tier: "gold", request_id: "50a3a3ff-756f-4fb0-9b5f-b6e965c87b66",
    starts_at: date(membershipTime + 500), expires_at: date(membershipTime + 5000) };
  await membership("/v1/admin/grants", { token: member.token, body: grant, status: 403 });
  const first = await membership("/v1/admin/grants", { token: manager.token, body: grant, status: 201 });
  assert.equal((await membership("/v1/admin/grants", { token: manager.token, body: grant })).data.reused, true);
  await membership("/v1/resources/fixture-reading", { status: 401 });
  await membership("/v1/resources/fixture-reading", { token: member.token, status: 404 });
  await membership("/v1/resources/fixture-reading", { token: manager.token, status: 404 });
  membershipTime += 1000;
  const simulation = "/v1/admin/resources/fixture-reading/access?subject=" + member.id;
  await membership(simulation,{token:member.token,status:403});
  const explanation = (await membership(simulation,{token:manager.token})).data;
  assert.equal(explanation.allowed,true);
  assert.equal(explanation.current_grants_until,grant.expires_at);
  assert.ok(!Object.hasOwn(explanation,"body"));
  const result = await membership("/v1/resources/fixture-reading", { token: member.token });
  assert.equal(result.data.body, confidential.body);
  assert.equal(result.headers.get("cache-control"), "no-store");
  await membership("/v1/resources/fixture-reading", { token: other.token, status: 404 });
  const privateClient = createMembershipClient(connectorOrigin);
  assert.equal((await privateClient.resource("fixture-reading", member.token)).body, confidential.body);
  assert.equal(await privateClient.resource("fixture-reading", other.token), null);
  const account = await membership("/v1/account", { token: member.token });
  assert.equal(account.data.tiers[0].key, "gold");
  const stats = check(await call("/v1/abilities/plugin-memberships/memberships-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(stats.result, { active_grants: 1, private_resources: 1 });
  const anonymous = check(await call("/v1/entries?q=fixture-reading", { token: null }), 200);
  assert.equal(anonymous.total, 0);

  await membership("/v1/admin/grants/" + first.data.grant.id + "/revoke",
    { token: manager.token, body: { expected_version: 1 } });
  assert.equal(await privateClient.resource("fixture-reading", member.token), null);
  await membership("/v1/admin/grants", { token: manager.token, status: 201,
    body: { ...grant, request_id:"09640dff-f83a-49b6-a66b-901b49334ac4", starts_at: date(membershipTime) } });
  assert.equal((await privateClient.resource("fixture-reading", member.token)).body, confidential.body);
  membershipTime += 4000;
  assert.equal(await privateClient.resource("fixture-reading", member.token), null);

  await membership("/v1/admin/grants", { token: manager.token, status: 201,
    body: { ...grant, request_id:"59526aa2-b03a-490f-9d0e-12192533c11f", starts_at: date(membershipTime), expires_at: date(membershipTime + 5000) } });
  assert.equal((await privateClient.resource("fixture-reading", member.token)).body, confidential.body);
  const bridgePath = "/v1/integrations/subscriptions/40a3a3ff-756f-4fb0-9b5f-b6e965c87b66";
  const snapshot = { subject: other.id, tier: "gold", active_until: date(membershipTime + 3000), revision: 1 };
  const sync = (body, status = 200, token = bridgeBearer) => membership(bridgePath, { method: "PUT", body, token, status });
  await sync(snapshot, 401, adminBearer);
  await sync(snapshot, 401, manager.token);
  await sync({ ...snapshot, tier: "bronze" }, 403);
  assert.deepEqual((await sync(snapshot)).data, { applied: true, stale: false, revision: 1, active: true });
  assert.deepEqual((await sync(snapshot)).data, { applied: false, stale: false, revision: 1, active: true });
  assert.equal((await privateClient.resource("fixture-reading", other.token)).body, confidential.body);
  await sync({ ...snapshot, subject: member.id, revision: 2 }, 409);
  await sync({ ...snapshot, active_until: null }, 409);
  const downgraded = await sync({ ...snapshot, tier: "silver", revision: 2 });
  assert.equal(downgraded.data.active, true);
  assert.equal(await privateClient.resource("fixture-reading", other.token), null);
  assert.equal((await sync(snapshot)).data.stale, true);
  await sync({ ...snapshot, tier: "silver", active_until: null, revision: 3 });
  assert.equal((await privateClient.resource("fixture-reading", member.token)).body, confidential.body);
  assert.equal(await privateClient.resource("fixture-reading", other.token), null);
  console.log("Dedicated subscription bearer, tier scope, monotonic replay and independent manual grant verified");

  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal(await privateClient.resource("fixture-reading", member.token), null);
  console.log("Pinned ZIP, active CMS identities, private read, no public exposure, expiry, revocation and fail-closed deactivation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
