import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createBookingServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p31-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const date = Date.parse("2026-12-08T12:00:00Z");
const schedule = JSON.parse(await readFile(join(packageRoot, "examples/schedule.json"), "utf8"));
const connector = createBookingServer({ cmsOrigin: origin, publicOrigin: "https://bookings.example.test", config: schedule,
  statusBearer: adminBearer, receiptSecret: secret(), databasePath: join(dir, "bookings.sqlite"), now: () => date });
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
    CMS_PLUGIN_BOOKINGS_BEARER: adminBearer,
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
  const installed = check(await call("/v1/extensions/packages/upload", { method: "POST",
    body: { data_base64: zip.toString("base64"), expected_sha256: release.sha256, expected_kind: "plugin" } }), 200);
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.bookings.")).length, 1);
  const newUser = async (name, role) => {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    return check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201).session.token;
  };
  const manager = await newUser("fixture-booking-manager", "super_admin");
  const outsider = await newUser("fixture-booking-outsider", "editor");
  async function booking(path, { body, token } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, { method: body ? "POST" : "GET", headers,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const payload = (response.headers.get("content-type") ?? "").startsWith("application/json") ? await response.json() : await response.text();
    return { status: response.status, payload };
  }
  const query = "?service=home-consultation&staff=harper&date=2026-12-09";
  const view = await booking("/book" + query);
  assert.match(view.payload, /Reserve appointment/u);
  const availability = await booking("/v1/availability" + query);
  const slot = availability.payload.slots[0].starts_at;
  const fixture = { service_id: "home-consultation", staff_id: "harper", starts_at: slot, customer: "Fixture Customer",
    email: "booking@example.test", consent: true };
  const holiday = "?service=home-consultation&staff=harper&date=2026-12-25";
  const holidayPage = await booking("/book" + holiday);
  assert.match(holidayPage.payload, /No slots are currently available/u);
  assert.doesNotMatch(holidayPage.payload, /Reserve appointment/u);
  assert.deepEqual((await booking("/v1/availability" + holiday)).payload.slots, []);
  const closedWindow = await booking("/v1/availability?service=site-visit&staff=harper&date=2026-12-24");
  assert.ok(closedWindow.payload.slots.every(({ ends_at }) => ends_at <= "2026-12-24T18:00:00.000Z"));
  assert.ok(closedWindow.payload.slots.some(({ ends_at }) => ends_at === "2026-12-24T18:00:00.000Z"));
  const unaffected = await booking("/v1/availability?service=home-consultation&staff=harper&date=2026-12-24");
  assert.ok(unaffected.payload.slots.some(({ starts_at }) => starts_at === "2026-12-24T18:00:00.000Z"));
  for (const [service_id, starts_at] of [["home-consultation", "2026-12-25T14:00:00.000Z"],
    ["site-visit", "2026-12-24T17:30:00.000Z"]]) {
    const denied = await booking("/v1/bookings", { body: { ...fixture, service_id, starts_at, request_id: randomUUID() } });
    assert.equal(denied.status, 409);
  }
  const candidate = [
    { ...fixture, request_id: "50a3a3ff-756f-4fb0-9b5f-b6e965c87b66" },
    { ...fixture, request_id: "09640dff-f83a-49b6-a66b-901b49334ac4" },
  ];
  const collision = await Promise.all(candidate.map((body) => booking("/v1/bookings", { body })));
  assert.deepEqual(collision.map(({ status }) => status).sort(), [201, 409]);
  const winner = collision.findIndex((item) => item.status === 201);
  const reserved = collision[winner].payload;
  const repeated = await booking("/v1/bookings", { body: candidate[winner] });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.payload.booking.id, reserved.booking.id);
  const privatePath = "/v1/admin/bookings?from=2026-12-09&until=2026-12-10";
  assert.equal((await booking(privatePath)).status, 401);
  assert.equal((await booking(privatePath, { token: outsider })).status, 403);
  const admin = await booking(privatePath, { token: manager });
  assert.equal(admin.payload.bookings.at(0).customer, fixture.customer);
  const ability = check(await call("/v1/abilities/plugin-bookings/bookings-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(ability.result, { upcoming: 1 });
  const link = new URL(reserved.cancel_url);
  assert.equal((await booking(link.pathname + link.search)).status, 200);
  assert.equal((await booking(privatePath, { token: manager })).payload.bookings.at(0).state, "confirmed");
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await booking("/v1/availability" + query)).status, 404);
  const cancelled = await booking("/cancel", { body: Object.fromEntries(link.searchParams) });
  assert.equal(cancelled.payload.state, "cancelled");
  console.log("Live CMS activation, dated closures, concurrent booking, secure operator listing and cancellation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
