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
import { createLearningServer } from "../src/server.mjs";
import { pathToFileURL } from "node:url";
const dir = await mkdtemp(join(tmpdir(), "kujo-p36-live-"));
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
const connector = createLearningServer({ cmsOrigin: origin, membershipsOrigin: membershipOrigin, statusBearer: adminBearer,
  databasePath: join(dir, "learning.sqlite"), now: () => fixtureTime });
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
    CMS_PLUGIN_LEARNING_MANAGEMENT_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.learning_management.")).length, 1);
  async function person(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      username: name, email: name + "@example.test", display_name: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const session = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: session.session.token };
  }
  const manager = await person("fixture-learning-manager", "super_admin");
  const student = await person("fixture-learning-student", "subscriber");
  const outsider = await person("fixture-learning-outsider", "subscriber");
  async function request(path, { body, token, method = body ? "POST" : "GET", status = 200, base = connectorOrigin } = {}) {
    const headers = { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const type = response.headers.get("content-type") ?? "";
    const data = type.startsWith("application/json") ? await response.json() : await response.text();
    assert.equal(response.status, status, data.error);
    return data;
  }
  await request("/v1/admin/tiers", { base: membershipOrigin, token: manager.token,
    body: { key: "gold", name: "Gold", rank: 3, active: true, expected_version: 0 } });
  const grant = await request("/v1/admin/grants", { base: membershipOrigin, token: manager.token, status: 201, body: {
    subject: student.id, tier: "gold", expires_at: new Date(fixtureTime + 100_000).toISOString(),
    request_id: "50a3a3ff-756f-4fb0-9b5f-b6e965c87b66",
  } });

  const types = check(await call("/v1/content-types"), 200);
  if (!types.items.some((type) => type.type_key === "course")) check(await call("/v1/content-types", {
    method: "POST", body: { type_key: "course", label: "Courses", singular_label: "Course" },
  }), 201);
  const fixture = JSON.parse(await readFile(join(packageRoot, "examples/course.json"), "utf8"));
  const outline = { ...fixture, meta: { learning: { ...fixture.meta.learning, tiers: ["gold"] } } };
  const privateCourse = check(await call("/v1/entries", { method: "POST", body: outline }), 201);
  const endpoint = "/v1/courses/" + fixture.slug;
  await request(endpoint, { status: 404 });
  const editor = "/v1/admin/courses/" + fixture.slug + "/lessons/";
  const quiz = JSON.parse(await readFile(join(packageRoot, "examples/quiz-lesson.json"), "utf8"));
  await request(editor + "introduction", { token: student.token, body: quiz, status: 403 });
  await request(editor + "introduction", { token: manager.token, body: quiz });
  await request(editor + "reflection", { token: manager.token, body: { ...quiz, body: "Fictitious protected reflection." } });
  check(await call("/v1/entries/" + privateCourse.id, { method: "PATCH", body: { status: "published" } }), 200);
  const courseCatalog = await request("/v1/courses");
  assert.equal(courseCatalog.courses.at(0).modules.at(0).lessons.length, 2);
  assert.equal(Object.hasOwn(courseCatalog.courses.at(0), "body"), false);
  assert.equal(Object.hasOwn(courseCatalog.courses.at(0).modules.at(0).lessons.at(0), "quiz"), false);
  await request(endpoint + "/enroll", { token: outsider.token, method: "POST", status: 403 });
  const introduction = endpoint + "/lessons/introduction";
  await request(introduction, { token: student.token, status: 403 });
  await request(endpoint + "/enroll", { token: student.token, method: "POST", status: 201 });
  const lesson = await request(introduction, { token: student.token });
  assert.equal(lesson.body, quiz.body);
  assert.equal(Object.hasOwn(lesson.quiz.questions.at(0), "answer"), false);
  assert.equal((await request(introduction + "/quiz", { token: student.token, status: 201,
    body: { expected_version: 1, answers: [1] } })).passed, false);
  assert.equal((await request(introduction + "/quiz", { token: student.token, status: 201,
    body: { expected_version: 1, answers: [0] } })).passed, true);
  await request(endpoint + "/certificate", { token: student.token, method: "POST", status: 409 });
  await request(endpoint + "/lessons/reflection/complete", { token: student.token, body: { expected_version: 1 } });
  assert.equal((await request(endpoint + "/progress", { token: student.token })).completed, 2);
  const complete = await request(endpoint + "/certificate", { token: student.token, method: "POST", status: 201 });
  assert.equal((await request(endpoint + "/certificate", { token: student.token, method: "POST" })).reused, true);
  const certificate = "/v1/certificates/" + complete.certificate.id;
  await request(certificate, { token: outsider.token, status: 404 });
  assert.match(await request(certificate + "?format=html", { token: student.token }), /Course completion certificate/u);
  assert.equal((await request(certificate + "?format=json", { token: student.token })).id, complete.certificate.id);
  await request(certificate + "?format=html&format=json", { token: student.token, status: 400 });
  const aggregate = check(await call("/v1/abilities/plugin-learning_management/learning-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(aggregate.result, { enrollments: 1, certificates: 1 });

  outline.meta.learning.modules[0].lessons[1].requires_quiz = true;
  check(await call("/v1/entries/" + privateCourse.id, { method: "PATCH", body: { meta: outline.meta } }), 200);
  const revised = await request(endpoint + "/progress", { token: student.token });
  assert.deepEqual(revised.lessons[1], { key: "reflection", version: 1, available: true, complete: false });
  await request(endpoint + "/certificate", { token: student.token, method: "POST", status: 409 });
  await request(endpoint + "/lessons/reflection/quiz", { token: student.token, status: 201, body: { expected_version: 1, answers: [0] } });
  const refreshed = await request(endpoint + "/certificate", { token: student.token, method: "POST", status: 201 });
  assert.notEqual(refreshed.certificate.id, complete.certificate.id);

  await request("/v1/admin/grants/" + grant.grant.id + "/revoke", { base: membershipOrigin, token: manager.token,
    body: { expected_version: 1 } });
  await request(introduction, { token: student.token, status: 403 });
  assert.equal((await request(certificate, { token: student.token })).id, complete.certificate.id);
  check(await call("/v1/entries", { method: "POST", body: { ...fixture, slug: "free-course", title: "Free course", status: "published" } }), 201);
  check(await call("/v1/plugins/" + dependency.extension.id, { method: "PATCH", body: { status: "inactive" } }), 200);
  await request("/v1/courses/free-course/enroll", { token: outsider.token, method: "POST", status: 201 });
  console.log("Pinned CMS learning connector, authored lessons, member and free enrollment, quiz, completion certificate and real membership revocation verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  if (membershipServer.listening) await new Promise((done) => membershipServer.close(done));
  await rm(dir, { recursive: true, force: true });
}
