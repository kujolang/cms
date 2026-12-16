import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
const archivedModule = file => process.env.SEARCH_ARCHIVE_DIR
  ? pathToFileURL(resolve(process.env.SEARCH_ARCHIVE_DIR, "src", file)).href : new URL("../src/" + file, import.meta.url).href;
const { createSearchServer } = await import(archivedModule("server.mjs"));
const { createSearchClient } = await import(archivedModule("frontend.mjs"));
const dir = await mkdtemp(join(tmpdir(), "kujo-p18-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createSearchServer({ cmsOrigin: origin, adminBearer, metricsPath: join(dir, "search.sqlite") });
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
    CMS_WEBMCP_ENABLED: "true",
    CMS_ALLOW_BOOTSTRAP_TOKEN: "true",
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_SEARCH_BEARER: adminBearer,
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
  const packageUpload = { data_base64: zip.toString("base64"), expected_kind: "plugin" };
  const mismatched = await call("/v1/extensions/packages/upload", {
    method: "POST", body: { ...packageUpload, expected_sha256: "0".repeat(64) },
  });
  check(mismatched, 422);
  assert.equal(mismatched.body.error.code, "package_digest_mismatch");
  const installed = check(await call("/v1/extensions/packages/upload", {
    method: "POST", body: { ...packageUpload, expected_sha256: release.sha256 },
  }), 200);
  assert.equal(installed.kind, "plugin");
  assert.equal(installed.package.sha256, release.sha256);
  console.log("CMS rejected a mismatched digest and installed the SHA-256-pinned ZIP");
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
  const initialRefresh = await fetch(connectorOrigin + "/v1/index/refresh", {
    method: "POST", headers: { authorization: "Bearer " + adminBearer },
  });
  assert.equal(initialRefresh.status, 200);
  const baseline = await initialRefresh.json();
  check(await call("/v1/ai/connectors/" + connectorKey + "/health", { method: "POST", body: {} }), 200);
  console.log("CMS configuration, activation and connector health verified");
  const abilities = check(await call("/v1/abilities/definitions"), 200);
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.search.")).length, 3);
  const words = "coastal walking";
  const publicEntry = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "article", slug: "public-lighthouse", title: "The Shore",
    body: "A detailed guide to coastal walking along the lighthouse trail.", status: "published",
  } }), 201);
  const hidden = [
    { slug: "draft-lighthouse", status: "draft", meta: {} },
    { slug: "excluded-lighthouse", status: "published", meta: { search_exclude: true } },
    { slug: "webmcp-hidden", status: "published", meta: { webmcp_exclude: true } },
  ];
  for (const { slug, status, meta } of hidden) {
    check(await call("/v1/entries", { method: "POST", body: {
      content_type_key: "article", slug, title: "Coastal Walking", body: "Never a public hit", status, meta,
    } }), 201);
  }
  const refreshPath = "/v1/abilities/plugin-search/search-refresh";
  check(await call(refreshPath + "/run", { method: "POST", body: { input: {} }, token: null }), 401);
  const preflight = await call(refreshPath + "/run", { method: "POST", body: { input: {} } });
  check(preflight, 409);
  assert.equal(preflight.body.error.code, "ability_approval_required");
  const { invocation_id } = preflight.body.error.details.receipt;
  const approval = check(await call(refreshPath + "/approvals", { method: "POST", body: { invocation_id } }), 201);
  const admitted = check(await call(refreshPath + "/run", { method: "POST", body: { input: {}, invocation_id, approval_id: approval.approval_id } }), 200);
  assert.equal(admitted.receipt.status, "succeeded");
  assert.deepEqual(admitted.result, { accepted: true, coalesced: false, status_path: "/v1/index" });
  let refreshed;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const status = await fetch(connectorOrigin + admitted.result.status_path, {
      headers: { authorization: "Bearer " + adminBearer }, signal: AbortSignal.timeout(2000),
    });
    assert.equal(status.status, 200);
    refreshed = await status.json();
    if (!refreshed.refresh_pending) break;
    await setTimeout(100);
  }
  assert.equal(refreshed.refresh_pending, false);
  assert.equal(refreshed.degraded, false);
  assert.equal(refreshed.indexed, baseline.indexed + 1);
  const reported = check(await call("/v1/abilities/plugin-search/search-status/run", { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(reported.result, refreshed);
  const search = createSearchClient(connectorOrigin);
  const runPreview = async (expected_top_id, require_complete = false) => {
    const child = spawn(process.execPath, [resolve(process.env.SEARCH_ARCHIVE_DIR ?? packageRoot, "src/cli.mjs"), "preview"], {
      env: { ...process.env, SEARCH_URL: connectorOrigin, SEARCH_ADMIN_BEARER: adminBearer },
      stdio: ["pipe", "pipe", "pipe"], timeout: 12_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.stdin.end(JSON.stringify({ synthetic: true, q: words, expected_top_id, ...(require_complete && { require_complete }) }));
    const [code] = await once(child, "close");
    return { code, result: stdout ? JSON.parse(stdout) : null, stderr };
  };
  const batchPath = "/v1/webmcp/record?ids=article:public-lighthouse,article:draft-lighthouse";
  const batch = check(await call(batchPath, {token:null}), 200);
  assert.deepEqual(batch.items.map(item => item.id), ["article:public-lighthouse"]);
  check(await call(batchPath + "&id=article:public-lighthouse", {token:null}), 400);
  const query = await search(words);
  assert.deepEqual(query.results.map((record) => record.id), ["article:public-lighthouse"]);
  const preview = await runPreview("article:public-lighthouse");
  assert.equal(preview.code, 0, preview.stderr);
  assert.deepEqual(preview.result, { ...query, top_hit: "article:public-lighthouse", expectation_met: true });
  const mismatch = await runPreview("article:draft-lighthouse");
  assert.equal(mismatch.code, 1);
  assert.equal(mismatch.result.expectation_met, false);
  const metrics = check(await call("/v1/abilities/plugin-search/search-metrics/run", { method: "POST", body: { input: {} } }), 200);
  assert.equal(metrics.result.days[0].queries, 1);
  assert.equal(metrics.result.days[0].empty, 0);
  check(await call("/v1/entries/" + publicEntry.id, { method: "PATCH", body: { status: "draft" } }), 200);
  assert.deepEqual(check(await call(batchPath, {token:null}), 200).items, []);
  assert.deepEqual((await runPreview(null)).result, { results: [], truncated: true, top_hit: null, expectation_met: true });
  const incomplete = await runPreview(null, true);
  assert.equal(incomplete.code, 1);
  assert.deepEqual(incomplete.result.checks, { complete: false });
  assert.deepEqual((await search(words)).results, []);
  console.log("Live body search, private CLI relevance preview, isolated metrics, stale-record suppression and Ability audit verified");
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  await assert.rejects(search(words), /404/u);
  console.log("Public query deactivation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
