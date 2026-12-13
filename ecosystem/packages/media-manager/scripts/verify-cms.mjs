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
import { createMediaServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p07-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createMediaServer({ cmsOrigin: origin, statusBearer: adminBearer,
  databasePath: join(dir, "media-manager.sqlite") });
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
    CMS_MEDIA_INBOX_DIR: join(dir, "media-inbox"),
    CMS_MEDIA_STORAGE_ADAPTER: "filesystem",
    CMS_EXTENSION_INBOX_DIR: join(dir, "inbox"),
    CMS_EXTENSION_STORE_DIR: join(dir, "store"),
    CMS_API_TOKEN: bootstrapBearer,
    CMS_ENV: "development",
    CMS_ALLOW_BOOTSTRAP_TOKEN: "true",
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_MEDIA_MANAGER_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((entry) => entry.id.startsWith("kujo.plugin.media_manager.")).length, 1);
  async function person(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    return check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201).session.token;
  }
  const manager = await person("fixture-media-manager", "super_admin");
  const outsider = await person("fixture-media-outsider", "subscriber");
  const editor = await person("fixture-media-editor", "editor");
  async function request(path, { body, token, method = body ? "POST" : "GET" } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, { method, headers,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    return { status: response.status, data: await response.json() };
  }
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kX1sAAAAASUVORK5CYII=";
  async function uploadImage(filename) {
    return check(await call("/v1/media/upload", { method: "POST", token: null, headers: { "x-cms-session": manager },
      body: { filename, data_base64: png, alt_text: "Fixture " + filename } }), 200);
  }
  const firstUpload = await uploadImage("coast.png");
  const secondUpload = await uploadImage("harbor.png");
  const first = firstUpload;
  const second = secondUpload;
  assert.notEqual(first.id, second.id);
  const example = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "article", title: "Media fixture", slug: "media-fixture", status: "draft",
    body: "![Coast](" + first.storage_path + ")", meta: { cover_image: first.storage_path, cover_media_id: first.id,
      seo: { og_image_url: first.storage_path },
      blocks: { schema: "kujo.cms.blocks/v1", blocks: [{ type: "image", src: first.storage_path }] } },
  } }), 201);
  check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "article", title: "Other entry", slug: "other-entry", status: "draft", body: "Unrelated prose.",
  } }), 201);
  assert.equal((await request("/v1/media")).status, 401);
  assert.equal((await request("/v1/media", { token: outsider })).status, 403);
  assert.equal((await request("/v1/media", { token: adminBearer })).status, 401);
  const library = await request("/v1/media?q=coast&mime=image/png", { token: manager });
  assert.equal(library.status, 200, JSON.stringify(library.data));
  assert.deepEqual(library.data.items.map((item) => item.id), [first.id]);
  const usage = await request("/v1/usage/" + first.id, { token: manager });
  assert.equal(usage.status, 200, JSON.stringify(usage.data));
  assert.equal(usage.data.truncated, false);
  assert.deepEqual(usage.data.coverage, { entries_complete: true, models_complete: true, references_complete: true });
  const partial = await request("/v1/usage/" + first.id + "?limit=1", { token: manager });
  assert.equal(partial.status, 200);
  assert.equal(partial.data.truncated, true);
  assert.deepEqual(partial.data.coverage, { entries_complete: false, models_complete: true, references_complete: true });
  assert.deepEqual(usage.data.entries.find((item) => item.id === example.id).matches,
    ["body", "meta.cover_image", "meta.cover_media_id", "meta.seo.og_image_url", "meta.blocks.blocks[0].src"]);
  assert.equal(check(await call("/v1/media/" + first.id), 200).meta_json, first.meta_json);
  const pair = { media_ids: [first.id, second.id] };
  const duplicates = await request("/v1/duplicates", { body: pair, token: manager });
  assert.equal(duplicates.status, 200, JSON.stringify(duplicates.data));
  const bytes = Buffer.from(png, "base64");
  assert.deepEqual(duplicates.data, { checked: 2, duplicates: [{ sha256: createHash("sha256").update(bytes).digest("hex"),
    size_bytes: bytes.length, ids: pair.media_ids }], unverified: [] });
  const linked = check(await call("/v1/media", { method: "POST", body: { filename: "external.png",
    mime_type: "image/png", size_bytes: bytes.length, storage_path: "https://media.example.test/unavailable.png",
    meta: { sha256: duplicates.data.duplicates[0].sha256 } } }), 201);
  const unverified = await request("/v1/duplicates", { body: { media_ids: [first.id, linked.id] }, token: manager });
  assert.equal(unverified.status, 200, JSON.stringify(unverified.data));
  assert.deepEqual(unverified.data, { checked: 1, duplicates: [],
    unverified: [{ id: linked.id, reason: "unmanaged_or_over_file_limit" }] });
  const collection = { ...pair, key: "coastal", name: "Coastal collection", expected_version: 0 };
  const saved = await request("/v1/collections", { body: collection, token: manager });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.version, 1);
  assert.deepEqual(saved.data.media_ids, pair.media_ids);
  assert.equal((await request("/v1/collections", { body: collection, token: manager })).status, 409);
  assert.deepEqual((await request("/v1/collections", { token: editor })).data, { collections: [] });
  assert.equal((await request("/v1/collections", { body: collection, token: editor })).status, 404);
  const update = { title: "Coastal exhibition", alt_text: "Cliffs on the coast", expected_updated_at: "outdated" };
  const path = "/v1/media/" + first.id;
  assert.equal((await request(path, { method: "PATCH", body: update, token: manager })).status, 409);
  update.expected_updated_at = String(first.updated_at);
  const edited = await request(path, { method: "PATCH", body: update, token: manager });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.changed, true);
  assert.equal(edited.data.media.title, update.title);
  assert.equal(edited.data.media.alt_text, update.alt_text);
  const currentMedia = check(await call(path), 200);
  assert.deepEqual(JSON.parse(currentMedia.meta_json), { ...JSON.parse(first.meta_json), title: update.title });
  assert.deepEqual((await request("/v1/duplicates", { body: pair, token: manager })).data, duplicates.data);
  const count = check(await call("/v1/abilities/plugin-media_manager/media-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(count.result, { collections: 1 });
  const collectionPath = "/v1/collections/coastal";
  assert.deepEqual((await request(collectionPath, { token: manager })).data.collection, saved.data);
  assert.equal((await request(collectionPath, { token: editor })).status, 404);
  const filtered = await request("/v1/collections?media_id=" + first.id + "&limit=1", { token: manager });
  assert.deepEqual(filtered.data.collections, [saved.data]);
  assert.deepEqual((await request("/v1/collections", { token: manager, body: { ...collection, expected_version: 1 } })).data, saved.data);
  const renamed = await request(collectionPath, { method: "PATCH", token: manager, body: { name: "New name", expected_version: 1 } });
  assert.equal(renamed.data.version, 2);
  assert.deepEqual(renamed.data.media_ids, pair.media_ids);
  assert.equal((await request(collectionPath + "?expected_version=1", { method: "DELETE", token: manager })).status, 409);
  assert.equal((await request(collectionPath + "?expected_version=2", { method: "DELETE", token: manager })).status, 200);
  assert.equal(check(await call(path), 200).id, first.id);
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await request(path, { token: manager })).status, 404);
  console.log("Pinned CMS ZIP, native uploads, authorization, entry usage, actual duplicate bytes, collection conflicts, metadata preservation and deactivation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
