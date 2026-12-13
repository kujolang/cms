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
import { createLocalizationServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p09-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const configuration = JSON.parse(await readFile(join(packageRoot, "examples/locales.json"), "utf8"));
const routeProbe = createServer().listen(0, "127.0.0.1");
await once(routeProbe, "listening");
const connectorPort = routeProbe.address().port;
await new Promise((done) => routeProbe.close(done));
const connectorOrigin = "http://127.0.0.1:" + connectorPort;
const connector = createLocalizationServer({ cmsOrigin: origin, statusBearer: adminBearer,
  siteOrigin: connectorOrigin, configuration });
connector.listen(connectorPort, "127.0.0.1");
await once(connector, "listening");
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
    CMS_PLUGIN_LOCALIZATION_BEARER: adminBearer,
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
  }).catch(error => { throw new Error(method + " " + path + " did not return", { cause: error }); });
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
  assert.equal(abilities.items.filter((entry) => entry.id.startsWith("kujo.plugin.localization.")).length, 1);
  async function entry(slug, title, locale, status = "published", group = "coast") {
    const body = { content_type_key: "article", slug, title, status, body: "CMS text with <script>literal</script>.",
      meta: locale ? { localization: { schema: "kujo.cms.localization/v1", locale, group } } : {} };
    return check(await call("/v1/entries", { method: "POST", body }), 201);
  }
  await entry("coast", "The coast", "en");
  const french = await entry("cote", "La côte", "fr");
  await entry("brouillon-prive", "Fictitious draft marker", "fr-ca", "draft");
  await entry("brouillon-doublon", "Fictitious duplicate marker", "fr-ca", "draft");
  await entry("coast-hidden", "Fictitious archived marker", "de", "archived");
  for (let index = 0; index < 50; index += 1) await entry("localization-filler-" + index, "Filler " + index);
  async function publicRequest(path, { token, redirect = "error" } = {}) {
    const response = await fetch(connectorOrigin + path, {
      redirect, signal: AbortSignal.timeout(10000), headers: token ? { authorization: "Bearer " + token } : {},
    });
    return { status: response.status, headers: response.headers,
      data: response.headers.get("content-type").includes("application/json") ? await response.json() : await response.text() };
  }
  const editor = check(await call("/v1/users", { method: "POST", body: {
    username: "fixture-localization-editor", email: "localization-editor@example.test", display_name: "Fixture editor",
    role_key: "super_admin", status: "active", password_hash: secret(), password_salt: secret(),
  } }), 201);
  const session = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: editor.id } }), 201).session.token;
  const statusPath = "/v1/editorial/groups/article/coast";
  assert.equal((await publicRequest(statusPath)).status, 401);
  const protectedStatus = await publicRequest(statusPath, { token: session });
  assert.equal(protectedStatus.status, 200);
  assert.deepEqual(protectedStatus.data.conflicts, [{ locale: "fr-ca", published: 0, drafts: 2 }]);
  assert.ok(!JSON.stringify(protectedStatus.data).includes("Fictitious"));
  const fallback = await publicRequest("/v1/groups/article/coast?locale=fr-ca");
  assert.equal(fallback.status, 200, JSON.stringify(fallback.data));
  assert.equal(fallback.data.resolved_locale, "fr");
  assert.equal(fallback.data.fallback, true);
  assert.equal((await publicRequest("/v1/groups/article/coast?locale=fr-ca&exact=true")).status, 404);
  assert.equal((await publicRequest("/v1/groups/article/coast?locale=fr&exact=true")).data.translation.slug, "cote");
  assert.equal(fallback.data.canonical, connectorOrigin + "/lang/fr/article/cote");
  assert.deepEqual(fallback.data.alternates.map((item) => item.hreflang), ["en", "fr", "x-default"]);
  assert.ok(!JSON.stringify(fallback.data).includes("Fictitious"));
  assert.equal(fallback.data.conflicts, undefined);
  const switched = await publicRequest("/v1/resolve/fr/article/cote?switch_to=en");
  assert.equal(switched.data.translation.slug, "coast");
  const redirect = await publicRequest("/lang/fr-ca/article/cote", { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "/lang/fr/article/cote");
  const html = await publicRequest("/lang/fr/article/cote");
  assert.equal(html.status, 200);
  assert.match(html.data, /<html lang="fr"/u);
  assert.match(html.data, /hreflang="en"/u);
  assert.match(html.data, /&lt;script&gt;literal&lt;\/script&gt;/u);
  assert.ok(!html.data.includes("<script>"));
  for (const path of ["/lang/fr-ca/article/brouillon-prive", "/lang/de/article/coast-hidden"]) {
    assert.equal((await publicRequest(path)).status, 404);
  }
  assert.deepEqual((await publicRequest("/v1/navigation/fr-ca")).data,
    { requested_locale: "fr-ca", resolved_locale: "fr", menu_key: "main-fr" });
  const sitemap = await publicRequest("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.data, /\/lang\/fr\/article\/cote/u);
  assert.match(sitemap.data, /hreflang="x-default"/u);
  assert.ok(!sitemap.data.includes("brouillon-prive"));
  assert.equal((await publicRequest("/v1/status")).status, 401);
  const count = check(await call("/v1/abilities/plugin-localization/localization-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(count.result, { groups: 1, translations: 2, rejected: 0 });
  check(await call("/v1/entries/" + french.id, { method: "PATCH", body: { status: "draft" } }), 200);
  const next = await publicRequest("/v1/groups/article/coast?locale=fr-ca");
  assert.equal(next.data.resolved_locale, "en");
  assert.ok(!JSON.stringify(next.data).includes("La côte"));
  const refreshed = check(await call("/v1/abilities/plugin-localization/localization-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(refreshed.result, { groups: 1, translations: 1, rejected: 0 });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await publicRequest("/sitemap.xml")).status, 404);
  assert.equal((await publicRequest("/v1/status", { token: adminBearer })).status, 503);
  console.log("Pinned CMS ZIP, paged variants, escaped HTML, localized routes and switches, draft exclusion, live withdrawal, sitemap and deactivation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
