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
import { createEventsServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p32-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createEventsServer({ cmsOrigin: origin, statusBearer: adminBearer,
  databasePath: join(dir, "events.sqlite"), now: () => Date.UTC(2027, 0, 1) });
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
    CMS_PLUGIN_EVENTS_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.events.")).length, 1);
  const types = check(await call("/v1/content-types"), 200);
  if (!types.items.some((type) => type.type_key === "event")) {
    check(await call("/v1/content-types", { method: "POST", body: { type_key: "event", label: "Events", singular_label: "Event" } }), 201);
  }
  const fixture = JSON.parse(await readFile(join(packageRoot, "examples/event.json"), "utf8"));
  const article = check(await call("/v1/entries", { method: "POST", body: { ...fixture, status: "published",
    meta: { ...fixture.meta, event: { ...fixture.meta.event, capacity: 1 }, internal: "not public" } } }), 201);
  check(await call("/v1/entries", { method: "POST", body: { ...fixture, slug: "hidden-event", title: "An unpublished event" } }), 201);

  async function addUser(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    return check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201).session.token;
  }
  const first = await addUser("fixture-event-first", "subscriber");
  const second = await addUser("fixture-event-second", "subscriber");
  const manager = await addUser("fixture-event-manager", "super_admin");
  async function request(path, { body, token, method = body ? "POST" : "GET" } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, { method, headers,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const data = (response.headers.get("content-type") ?? "").startsWith("application/json") ? await response.json() : await response.text();
    return { status: response.status, data };
  }
  const publicIndex = await request("/v1/events");
  assert.equal(publicIndex.status, 200, JSON.stringify(publicIndex.data));
  assert.deepEqual(publicIndex.data.events.map((event) => event.slug), [fixture.slug]);
  const published = await request("/events/" + fixture.slug);
  assert.match(published.data, /Harbor Workshop/u);
  assert.match(published.data, /Mara Ellison/u);
  assert.doesNotMatch(published.data, /not public/u);
  assert.equal((await request("/v1/events/hidden-event")).status, 404);

  const path = "/v1/events/" + fixture.slug + "/registrations";
  assert.equal((await request(path, { method: "POST" })).status, 401);
  const claims = await Promise.all([first, second].map((token) => request(path, { method: "POST", token })));
  assert.deepEqual(claims.map(({ status }) => status).sort(), [201, 409]);
  const winnerIndex = claims.findIndex((claim) => claim.status === 201);
  const winner = [first, second][winnerIndex];
  const other = [second, first][winnerIndex];
  const bookingId = claims[winnerIndex].data.id;
  assert.equal((await request(path, { method: "POST", token: winner })).data.id, bookingId);
  const queuePath = "/v1/me/events/" + fixture.slug + "/waitlist";
  assert.equal((await request(queuePath)).status,401);
  assert.equal((await request(queuePath+"/join",{method:"POST",token:other})).data.position,1);
  assert.equal((await request(queuePath,{token:winner})).data.position,null);
  const rosterPath = "/v1/admin/events/" + article.id + "/registrations";
  assert.equal((await request(rosterPath, { token: winner })).status, 403);
  assert.equal((await request(rosterPath, { token: manager })).data.registrations.length, 1);
  assert.equal((await request("/v1/registrations/" + bookingId + "/cancel", { method: "POST", token: other })).status, 404);
  const attended = await request("/v1/registrations/" + bookingId + "/attendance", { token: manager, body: { present: true } });
  assert.equal(attended.status, 200);
  assert.ok(attended.data.attended_at);
  assert.equal((await request("/v1/registrations/" + bookingId + "/cancel", { method: "POST", token: winner })).status, 409);
  await request("/v1/registrations/" + bookingId + "/attendance", { token: manager, body: { present: false } });
  assert.equal((await request("/v1/registrations/" + bookingId + "/cancel", { method: "POST", token: winner })).status, 200);
  assert.equal((await request(queuePath,{token:other})).data.can_register,true);
  assert.equal((await request(path,{method:"POST",token:winner})).status,409);
  assert.equal((await request(path, { method: "POST", token: other })).status, 201);
  const stat = check(await call("/v1/abilities/plugin-events/events-status/run", { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(stat.result, { registrations: 1 });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await request(path, { method: "POST", token: winner })).status, 404);
  assert.equal((await request("/v1/me/registrations", { token: other })).data.registrations.length, 1);
  console.log("Published CMS schedule, private attendee sessions, concurrent capacity, cancellation, protected roster and attendance verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
