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
import { createDiscountServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p26-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const integrationBearer = secret();
let fixtureTime = Date.UTC(2026, 11, 9);
const connector = createDiscountServer({ cmsOrigin: origin, statusBearer: adminBearer, integrationBearer,
  databasePath: join(dir, "discounts.sqlite"), now: () => fixtureTime });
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
    CMS_PLUGIN_DISCOUNTS_COUPONS_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((entry) => entry.id.startsWith("kujo.plugin.discounts_coupons.")).length, 1);
  async function person(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    return check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201).session.token;
  }
  const manager = await person("fixture-discounts-manager", "super_admin");
  const outsider = await person("fixture-discounts-outsider", "subscriber");
  async function request(path, { body, token } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, { method: body ? "POST" : "GET", headers,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    return { status: response.status, data: await response.json() };
  }
  const terms = {
    ...JSON.parse(await readFile(join(packageRoot, "examples/coupon.json"), "utf8")), usage_limit: 1,
    ends_at: new Date(fixtureTime + 1000).toISOString(),
  };
  const order = JSON.parse(await readFile(join(packageRoot, "examples/order.json"), "utf8"));
  assert.equal((await request("/v1/admin/coupons", { token: outsider, body: terms })).status, 403);
  assert.equal((await request("/v1/admin/coupons", { token: integrationBearer, body: terms })).status, 401);
  assert.equal((await request("/v1/admin/coupons", { token: manager, body: terms })).status, 200);
  assert.equal((await request("/v1/admin/coupons?offset=0x0", { token: manager })).status, 400);
  assert.equal((await request("/v1/preview", { token: manager, body: order })).status, 401);
  assert.equal((await request("/v1/preview", { token: adminBearer, body: order })).status, 401);
  const preview = await request("/v1/preview", { token: integrationBearer, body: order });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.discount_minor, 525);
  assert.equal(preview.data.total_minor, 3275);
  assert.equal(preview.data.remaining_uses, 1);
  const contenders = [
    { ...order, expected_coupon_version: preview.data.coupon_version },
    { ...order, order_id: "second-fixture-order", expected_coupon_version: preview.data.coupon_version },
  ];
  const replies = await Promise.all(contenders.map((body) => request("/v1/redeem", { token: integrationBearer, body })));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  const winnerIndex = replies.findIndex((item) => item.status === 200);
  const winner = replies[winnerIndex].data;
  fixtureTime += 1500;
  const retry = await request("/v1/redeem", { token: integrationBearer, body: contenders[winnerIndex] });
  assert.deepEqual(retry.data, { ...winner, reused: true });
  const lookup = "/v1/admin/redemptions/" + winner.order_id;
  const recovered = await request(lookup, { token: manager });
  assert.equal(recovered.status, 200);
  assert.deepEqual({ ...recovered.data, reused: false }, winner);
  assert.equal((await request(lookup, { token: outsider })).status, 403);
  const scoped = "/v1/admin/redemptions?" + new URLSearchParams({
    code: winner.code, currency: winner.currency, minimum: String(winner.discount_minor), from: new Date(winner.redeemed_at).toISOString(),
  });
  const report = await request(scoped, { token: manager });
  assert.equal(report.status, 200);
  assert.deepEqual(report.data.items.map(row => row.order_id), [winner.order_id]);
  const upper = "/v1/admin/redemptions?minimum=";
  assert.equal((await request(upper + Number.MAX_SAFE_INTEGER, { token: manager })).status, 200);
  assert.equal((await request(upper + (Number.MAX_SAFE_INTEGER + 1), { token: manager })).status, 400);
  assert.equal((await request(scoped, { token: outsider })).status, 403);
  const conflict = await request("/v1/redeem", {
    token: integrationBearer, body: { ...contenders[winnerIndex], lines: [{ sku: "harbor-shirt", quantity: 2, unit_minor: 3500 }] },
  });
  assert.equal(conflict.status, 409);
  const count = check(await call("/v1/abilities/plugin-discounts_coupons/discounts-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(count.result, { coupons: 1, redemptions: 1 });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await request("/v1/preview", { token: integrationBearer, body: order })).status, 404);
  console.log("Pinned CMS ZIP, separate credentials, exact preview, concurrent quota, replay after expiry and deactivation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
