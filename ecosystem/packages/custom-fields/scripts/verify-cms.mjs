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
import { createValidationServer } from "../src/server.mjs";
import { createFieldWorkflow } from "../src/cms.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p03-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const connector = createValidationServer({ bearer: adminBearer });
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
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
    CMS_PLUGIN_CUSTOM_FIELDS_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.custom_fields.")).length, 1);
  const definition = JSON.parse(await readFile(join(packageRoot, "examples/listing-fields.json"), "utf8"));
  const sample = JSON.parse(await readFile(join(packageRoot, "examples/listing-values.json"), "utf8"));
  const existing = check(await call("/v1/content-types", { method: "POST", body: {
    type_key: "fixture_listing", label: "Listings", singular_label: "Listing",
    supports: { custom_fields: definition, search: true },
  } }), 201);
  const draft = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "page", slug: "private-agent", title: "Private agent profile", body: "Draft fixture", status: "draft",
  } }), 201);
  const published = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "page", slug: "public-agent", title: "Public agent profile", body: "Public fixture", status: "published",
  } }), 201);
  const entry = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "fixture_listing", slug: "harbor-point-home", title: "Harbor Point home",
    body: "A portable fixture description.", status: "published", meta: { unrelated: "preserved" },
  } }), 201);
  const media = check(await call("/v1/media", { method: "POST", body: {
    filename: "home.webp", mime_type: "image/webp", storage_path: "/fixtures/home.webp", size_bytes: 0,
  } }), 201);
  const workflow = createFieldWorkflow({ cmsOrigin: origin, bearer: bootstrapBearer });
  const values = { ...sample, agent: published.id, photos: [{ image: media.id }] };
  const edit = { contentTypeId: existing.id, entryId: entry.id, values };
  await assert.rejects(workflow({ ...edit, values: { ...values, agent: draft.id } }), /resource is unavailable/u);
  await assert.rejects(workflow({ ...edit, values: { ...values, agent: entry.id } }), /eligible entry/u);
  const preview = await workflow(edit);
  assert.equal(preview.applied, false);
  assert.equal(preview.changed, true);
  assert.equal(preview.references.length, 2);
  const committed = await workflow({ ...edit, apply: true, expectedVersion: preview.version });
  assert.equal(committed.applied, true);
  assert.ok(committed.revision_id > 0);
  const live = check(await call("/v1/entries/" + entry.id, { token: null }), 200);
  assert.deepEqual(JSON.parse(live.meta_json), { unrelated: "preserved", custom_fields: values });
  assert.equal((await workflow({ ...edit, apply: true })).changed, false);
  await assert.rejects(workflow({ ...edit, apply: true, expectedVersion: preview.version }), /changed since preview/u);
  console.log("CMS field definitions, resource references, revision, replay and public projection verified");

  const route = "/v1/abilities/plugin-custom_fields/fields-validate";
  const input = { definition, values };
  check(await call(route + "/run", { method: "POST", body: { input }, token: null }), 401);
  const preflight = await call(route + "/run", { method: "POST", body: { input } });
  check(preflight, 409);
  const { invocation_id } = preflight.body.error.details.receipt;
  const approval = check(await call(route + "/approvals", { method: "POST", body: { invocation_id } }), 201);
  const result = check(await call(route + "/run", { method: "POST", body: { input, invocation_id, approval_id: approval.approval_id } }), 200);
  assert.deepEqual(result.result, { valid: true, references: 2 });
  console.log("Scoped CMS Ability validation verified with request-bound approval");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
