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
import { createCommunityServer } from "../src/server.mjs";
import { pathToFileURL } from "node:url";
const dir = await mkdtemp(join(tmpdir(), "kujo-p37-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const membershipPackage = join(root, "ecosystem/packages/memberships");
const { createMembershipServer } = await import(pathToFileURL(join(membershipPackage, "src/server.mjs")).href);
const membershipBearer = secret();
const fixtureTime = Date.UTC(2026, 11, 9, 10);
const membershipServer = createMembershipServer({ cmsOrigin: origin, statusBearer: membershipBearer,
  databasePath: join(dir, "memberships.sqlite"), now: () => fixtureTime });
membershipServer.listen(0, "127.0.0.1");
await once(membershipServer, "listening");
const membershipOrigin = "http://127.0.0.1:" + membershipServer.address().port;
const connector = createCommunityServer({ cmsOrigin: origin, membershipsOrigin: membershipOrigin, statusBearer: adminBearer,
  databasePath: join(dir, "community.sqlite"), now: () => fixtureTime });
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
    CMS_PLUGIN_MEMBERSHIPS_BEARER: membershipBearer,
    CMS_PLUGIN_COMMUNITY_BEARER: adminBearer,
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
  const depRelease = JSON.parse(await readFile(join(membershipPackage, "dist/release.json"), "utf8"));
  const depZip = await readFile(join(membershipPackage, "dist", depRelease.artifact));
  const dependency = check(await call("/v1/extensions/packages/upload", { method: "POST", body: {
    data_base64: depZip.toString("base64"), expected_kind: "plugin", expected_sha256: depRelease.sha256,
  } }), 200);
  check(await call("/v1/plugins/" + dependency.extension.id, { method: "PATCH", body: { status: "active" } }), 200);
  const abilities = check(await call("/v1/abilities/definitions"), 200);
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.community.")).length, 1);
  async function person(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const session = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: session.session.token };
  }
  const manager = await person("fixture-community-manager", "super_admin");
  const first = await person("fixture-community-first", "subscriber");
  const second = await person("fixture-community-second", "subscriber");
  const outsider = await person("fixture-community-outsider", "subscriber");

  async function request(path, { body, token, status = 200, base = connectorOrigin } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(base + path, { method: body ? "POST" : "GET", headers,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  }
  for (const [tier, rank] of [["bronze", 1], ["gold", 3]]) {
    await request("/v1/admin/tiers", { base: membershipOrigin, token: manager.token,
      body: { key: tier, name: tier, rank, active: true, expected_version: 0 } });
  }
  const exp = new Date(fixtureTime + 100_000).toISOString();
  const firstGrant = await request("/v1/admin/grants", { base: membershipOrigin, token: manager.token, status: 201, body: {
    subject: first.id, tier: "gold", expires_at: exp, request_id: "50a3a3ff-756f-4fb0-9b5f-b6e965c87b66",
  } });
  await request("/v1/admin/grants", { base: membershipOrigin, token: manager.token, status: 201, body: {
    subject: second.id, tier: "bronze", expires_at: exp, request_id: "09640dff-f83a-49b6-a66b-901b49334ac4",
  } });
  const setup = JSON.parse(await readFile(join(packageRoot, "examples/group.json"), "utf8"));
  await request("/v1/admin/groups", { token: manager.token, body: setup });
  await request("/v1/admin/groups", { token: manager.token, body: { ...setup, key: "gold-room", tiers: ["gold"] } });

  await request("/v1/groups", { status: 401 });
  await request("/v1/groups", { token: outsider.token, status: 403 });
  await request("/v1/groups", { token: manager.token, status: 403 });
  assert.equal((await request("/v1/groups", { token: first.token })).groups.length, 2);
  assert.equal((await request("/v1/groups", { token: second.token })).groups.length, 1);
  await request("/v1/groups/gold-room/threads", { token: second.token, status: 404 });

  const opened = await request("/v1/groups/member-lounge/threads", { token: first.token, status: 201,
    body: { title: "Verified discussion", body: "Fictitious member posting" } });
  const discussion = "/v1/threads/" + opened.id;
  const memberProfile = { name: "Workshop novelist", bio: "Making books in the workshop.", shared: true, expected_version: 0 };
  await request("/v1/profile", { status: 401 });
  await request("/v1/profile", { token: outsider.token, body: memberProfile, status: 403 });
  await request("/v1/profile", { token: second.token, body: { ...memberProfile, subject: first.id }, status: 400 });
  await request("/v1/profile", { token: first.token, body: memberProfile });
  const profileCli = await promisify(execFile)(process.execPath, ["src/cli.mjs", "GET", "/v1/profile"], {
    cwd: packageRoot, env: { ...process.env, COMMUNITY_URL: connectorOrigin, CMS_SESSION_TOKEN: first.token }, timeout: 5000,
  });
  assert.equal(JSON.parse(profileCli.stdout).name, memberProfile.name);
  assert.equal((await request("/v1/profile", { token: second.token })).version, 0);
  const sharedPost = (await request(discussion, { token: second.token })).posts[0];
  assert.deepEqual(sharedPost.profile, { name: memberProfile.name, bio: memberProfile.bio });
  assert.ok(!Object.hasOwn(sharedPost, "author_id"));
  await request(discussion, { token: outsider.token, status: 403 });
  const reply = await request(discussion + "/replies", { token: second.token, status: 201, body: { body: "Fictitious reply" } });
  const report = await request(discussion + "/reports", { token: first.token, status: 201,
    body: { post_id: reply.id, reason: "off_topic" } });
  await request("/v1/admin/reports", { token: second.token, status: 403 });
  const queue = await request("/v1/admin/reports", { token: manager.token });
  await request("/v1/admin/reports?state=open&state=resolved", { token: manager.token, status: 400 });
  await request("/v1/groups/member-lounge/threads?offset=0x0", { token: first.token, status: 400 });
  assert.equal(queue.reports.at(0).id, report.id);
  await request("/v1/admin/posts/" + reply.id, { token: manager.token,
    body: { action: "hide", expected_version: queue.reports[0].post_version } });
  assert.equal((await request(discussion, { token: first.token })).posts.length, 1);
  await request("/v1/admin/threads/" + opened.id, { token: manager.token,
    body: { action: "lock", expected_version: queue.reports[0].thread_version } });
  await request(discussion + "/replies", { token: second.token, status: 409, body: { body: "Denied reply" } });
  await request("/v1/admin/reports/" + report.id, { token: manager.token,
    body: { action: "resolve", expected_version: 1 } });
  const aggregate = check(await call("/v1/abilities/plugin-community/community-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(aggregate.result, { discussion_threads: 1, open_reports: 0 });

  await request("/v1/admin/grants/" + firstGrant.grant.id + "/revoke", { base: membershipOrigin, token: manager.token,
    body: { expected_version: 1 } });
  await request(discussion, { token: first.token, status: 403 });
  await request("/v1/profile", { token: first.token, body: { ...memberProfile, shared: false, expected_version: 1 } });
  assert.ok(!Object.hasOwn((await request(discussion, { token: second.token })).posts[0], "profile"));
  await new Promise((done) => membershipServer.close(done));
  await request(discussion, { token: second.token, status: 503 });
  console.log("Both pinned plugins, scoped membership, profile visibility and withdrawal, private replies, moderation and revocation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  if (membershipServer.listening) await new Promise((done) => membershipServer.close(done));
  await rm(dir, { recursive: true, force: true });
}
