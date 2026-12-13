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
import { createJobBoardServer } from "../src/server.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p39-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
let fixtureTime = Date.UTC(2026, 11, 9, 12);
const routeProbe = createServer().listen(0, "127.0.0.1");
await once(routeProbe, "listening");
const connectorPort = routeProbe.address().port;
await new Promise((done) => routeProbe.close(done));
const connectorOrigin = "http://127.0.0.1:" + connectorPort;
const connector = createJobBoardServer({ cmsOrigin: origin, statusBearer: adminBearer,
  publicOrigin: connectorOrigin, databasePath: join(dir, "job-board.sqlite"), retentionDays: 1,
  noticeText: "Fictitious recruitment privacy notice.", now: () => fixtureTime });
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
    CMS_PLUGIN_JOB_BOARD_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((entry) => entry.id.startsWith("kujo.plugin.job_board.")).length, 1);
  const types = ["employer_profile", "job_listing"];
  for (const type of types) {
    check(await call("/v1/content-types", { method: "POST", body: { type_key: type, label: type, singular_label: type } }), 201);
  }
  const companyFixture = JSON.parse(await readFile(join(packageRoot, "examples/employer.json"), "utf8"));
  const company = check(await call("/v1/entries", { method: "POST", body: companyFixture }), 201);
  check(await call("/v1/entries", { method: "POST", body: {
    ...companyFixture, slug: "hidden-company", title: "Fictitious draft employer", status: "draft",
  } }), 201);
  const listing = JSON.parse(await readFile(join(packageRoot, "examples/listing.json"), "utf8"));
  const conditions = { ...listing.meta.job_board, closes_at: new Date(fixtureTime + 60_000).toISOString() };
  listing.meta = { job_board: conditions };
  const listingEntry = check(await call("/v1/entries", { method: "POST", body: listing }), 201);
  const other = check(await call("/v1/entries", { method: "POST", body: {
    ...listing, slug: "other-opening", title: "Other opening",
    meta: { job_board: { ...conditions, employment: "contract", workplace: "hybrid" } },
  } }), 201);
  async function alternate(slug, title, status, metadata) {
    return check(await call("/v1/entries", { method: "POST", body: {
      ...listing, slug, title, status, meta: { job_board: { ...conditions, ...metadata } },
    } }), 201);
  }
  await alternate("old-opening", "Expired opening", "published", { closes_at: new Date(fixtureTime - 1).toISOString() });
  await alternate("unannounced-opening", "Fictitious draft opening", "draft", {});
  await alternate("hidden-opening", "Fictitious hidden employer opening", "published", { employer_slug: "hidden-company" });
  async function person(username, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username, email: username + "@example.test", display_name: username, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const { session } = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: session.token };
  }
  const admin = await person("fixture-job-admin", "super_admin");
  const editor = await person("fixture-job-editor", "editor");
  const viewer = await person("fixture-job-viewer", "viewer");
  async function request(path, { bearer, body, method = body ? "POST" : "GET", headers = {} } = {}) {
    const response = await fetch(connectorOrigin + path, { method, signal: AbortSignal.timeout(10000),
      headers: { ...headers, ...(bearer ? { authorization: "Bearer " + bearer } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: response.headers.get("content-type").includes("application/json") ? await response.json() : await response.text() };
  }
  const publicBoard = await request("/v1/jobs?q=Design&workplace=remote&employment=full-time");
  assert.equal(publicBoard.status, 200, JSON.stringify(publicBoard.data));
  assert.deepEqual(publicBoard.data.items.map((item) => item.slug), [listing.slug]);
  assert.equal((await request("/v1/jobs")).data.total, 2);
  const sorted = await request("/v1/jobs?sort=title&limit=1");
  assert.equal(sorted.data.items[0].title, "Other opening");
  assert.equal(sorted.data.next_offset,1);
  assert.equal((await request("/v1/jobs?sort=title&limit=1&offset=1")).data.next_offset,null);
  assert.ok((await request("/v1/jobs?employer=" + companyFixture.slug)).data.total > 0);
  assert.equal((await request("/v1/jobs?employer=unknown-company")).data.total,0);
  assert.equal((await request("/v1/jobs?limit=1&limit=2")).status,400);
  const browserBoard = await request("/jobs?employment=contract");
  assert.match(browserBoard.data, /value="contract" selected/u);
  assert.match(browserBoard.data, /Other opening/u);
  assert.ok(!browserBoard.data.includes("Studio designer"));
  for (const slug of ["old-opening", "unannounced-opening", "hidden-opening"]) assert.equal((await request("/v1/jobs/" + slug)).status, 404);
  assert.equal((await request("/v1/employers/hidden-company")).status, 404);
  assert.equal((await request("/v1/employers/" + companyFixture.slug)).data.employer.name, companyFixture.title);
  const detail = await request("/jobs/" + listing.slug);
  assert.equal(detail.status, 200);
  assert.match(detail.data, /I agree to the application privacy notice/u);
  const intake = "/v1/jobs/" + listing.slug + "/applications";
  const body = { name: "Fictitious Applicant", email: "candidate@example.test", message: "An entirely fictitious application.",
    consent: true, notice_version: "applications-v1", request_id: randomUUID() };
  assert.equal((await request(intake, { body: { ...body, consent: false } })).status, 422);
  assert.equal((await request(intake, { body, headers: { origin: "https://different.example.test" } })).status, 403);
  const received = await request(intake, { body });
  assert.equal(received.status, 202, JSON.stringify(received.data));
  assert.deepEqual((await request(intake, { body })).data, received.data);
  assert.equal((await request(intake, { body: { ...body, message: "Different application." } })).status, 409);
  const otherIntake = await request("/v1/jobs/other-opening/applications", { body });
  assert.equal(otherIntake.status, 202);
  assert.ok(!JSON.stringify((await request("/v1/jobs/" + listing.slug)).data).includes(body.email));
  const path = "/v1/admin/jobs/" + listingEntry.id;
  const applicant = path + "/applications/" + received.data.receipt;
  assert.equal((await request(applicant)).status, 401);
  assert.equal((await request(applicant, { bearer: adminBearer })).status, 401);
  assert.equal((await request(applicant, { bearer: editor.token })).status, 404);
  assert.equal((await request(applicant, { bearer: viewer.token })).status, 403);
  assert.equal((await request(path + "/scope", { bearer: editor.token, body: { user_id: editor.id, enabled: true } })).status, 403);
  assert.equal((await request(path + "/scope", { bearer: admin.token, body: { user_id: editor.id, enabled: true } })).status, 200);
  assert.equal((await request(applicant, { bearer: editor.token })).data.email, body.email);
  const workflow = await request(applicant, { bearer: editor.token, method: "PATCH", body: { expected_version: 1, status: "reviewing" } });
  assert.equal(workflow.status, 200, JSON.stringify(workflow.data));
  assert.equal(workflow.data.status, "reviewing");
  assert.deepEqual(workflow.data.available_transitions,["shortlisted","rejected","withdrawn"]);
  assert.equal((await request(path + "/applications?limit=0", {bearer:editor.token})).status,400);
  assert.equal((await request(path + "/applications?status=reviewing&status=received", {bearer:editor.token})).status,400);
  const overview = await request(path + "/overview", { bearer: editor.token });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.counts.reviewing, 1);
  assert.equal(overview.data.total, 1);
  assert.ok(!JSON.stringify(overview.data).includes(body.email));
  assert.equal((await request(path + "/applications?status=reviewing", { bearer: editor.token })).data.items[0].id, received.data.receipt);
  assert.equal((await request(applicant, { bearer: editor.token, method: "PATCH", body: { expected_version: 1, status: "rejected" } })).status, 409);
  assert.equal((await request(path + "/scope", { bearer: admin.token, body: { user_id: editor.id, enabled: false } })).status, 200);
  assert.equal((await request(applicant, { bearer: editor.token })).status, 404);
  assert.equal((await request(path + "/scope", { bearer: admin.token, body: { user_id: editor.id, enabled: true } })).status, 200);
  const otherPath = "/v1/admin/jobs/" + other.id;
  assert.equal((await request(otherPath + "/applications", { bearer: editor.token })).status, 404);
  assert.equal((await request(otherPath + "/overview", { bearer: editor.token })).status, 404);
  assert.equal((await request(path + "/retention", { bearer: editor.token, body: { apply: true } })).status, 403);
  check(await call("/v1/entries/" + company.id, { method: "PATCH", body: { status: "draft" } }), 200);
  assert.equal((await request("/v1/jobs")).data.total, 0);
  check(await call("/v1/entries/" + company.id, { method: "PATCH", body: { status: "published" } }), 200);
  fixtureTime += 60_000;
  assert.equal((await request("/v1/jobs/" + listing.slug)).status, 404);
  assert.equal((await request(intake, { body: { ...body, request_id: randomUUID() } })).status, 404);
  fixtureTime += 86_400_000;
  assert.equal((await request(applicant, { bearer: editor.token })).status, 404);
  assert.equal((await request(path + "/retention", { bearer: admin.token, body: {} })).data.expired, 1);
  assert.equal((await request(path + "/retention", { bearer: admin.token, body: { apply: true } })).data.removed, 1);
  assert.equal((await request(otherPath + "/retention", { bearer: admin.token, body: {} })).data.expired, 1);
  const count = check(await call("/v1/abilities/plugin-job_board/jobs-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(count.result, { retention_days: 1 });
  check(await call("/v1/plugins/" + plugin.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  assert.equal((await request("/v1/jobs")).status, 404);
  console.log("Pinned CMS ZIP, published listings and employers, application consent and retry, CMS role and scope, expiry, private workflow and retention verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
