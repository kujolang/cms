import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";

const packageRoot = resolve(import.meta.dirname, "..");
const root = resolve(process.env.CMS_REPO ?? resolve(packageRoot, "../../.."));
import { createEditorialServer } from "../src/server.mjs";
import { composeEntryHash } from "../src/workflow.mjs";
const dir = await mkdtemp(join(tmpdir(), "kujo-p05-live-"));
const secret = () => randomBytes(32).toString("hex");
const bootstrapBearer = "Fixture_A1-" + secret();
const adminBearer = secret();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = "http://127.0.0.1:" + port;
const connector = createEditorialServer({ cmsOrigin: origin, serviceBearer: adminBearer, databasePath: join(dir, "editorial.sqlite") });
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
    CMS_PLUGIN_EDITORIAL_WORKFLOW_BEARER: adminBearer,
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
  assert.equal(abilities.items.filter((ability) => ability.id.startsWith("kujo.plugin.editorial_workflow.")).length, 1);
  async function user(name, role) {
    const account = check(await call("/v1/users", { method: "POST", body: {
      email: name + "@example.test", display_name: name, username: name, role_key: role, status: "active",
      password_hash: secret(), password_salt: secret(),
    } }), 201);
    const identity = check(await call("/v1/auth/sessions", { method: "POST", body: { user_id: account.id } }), 201);
    return { id: account.id, token: identity.session.token };
  }
  const owner = await user("fixture-owner", "super_admin");
  const author = await user("fixture-author", "author");
  const editor = await user("fixture-editor", "editor");
  const outsider = await user("fixture-outsider", "editor");
  const draft = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: "article", slug: "reviewed-fixture", title: "Reviewed draft", body: "Editorial fixture body", status: "draft",
  } }), 201);

  async function workflow(actor, path, body, status = 200) {
    const headers = { authorization: "Bearer " + actor.token, ...(body ? { "content-type": "application/json" } : {}) };
    const response = await fetch(connectorOrigin + path, {
      method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  }
  const person = { entry_id: draft.id, assignee_id: author.id, reviewer_id: editor.id };
  await workflow(author, "/v1/workflows", person, 403);
  await workflow({ token: adminBearer }, "/v1/workflows", person, 403).catch(async (error) => {
    if (error.actual !== 401) throw error;
  });
  const assignment = await workflow(owner, "/v1/workflows", person, 201);
  const item = "/v1/workflows/" + draft.id;
  await workflow(outsider, item, null, 404);
  const assignedWriter = await workflow(author, "/v1/inbox");
  const assignedReviewer = await workflow(editor, "/v1/inbox");
  assert.deepEqual(assignedWriter.events.map(event => [event.entry_id, event.action]), [[draft.id, "assigned"]]);
  assert.deepEqual(assignedReviewer.events.map(event => [event.entry_id, event.action]), [[draft.id, "review_assigned"]]);
  assert.deepEqual((await workflow(outsider, "/v1/inbox")).events, []);
  assert.deepEqual((await workflow(author, "/v1/workflows?stage=writing&role=writer")).assignments.map(row => row.entry_id), [draft.id]);
  assert.deepEqual((await workflow(author, "/v1/workflows?stage=writing&role=reviewer")).assignments, []);
  assert.deepEqual((await workflow(author, "/v1/inbox?limit=1&before=" + assignedWriter.events[0].id)).events, []);
  await workflow(owner, "/v1/workflows", person, 409);
  assert.equal((await workflow(editor, "/v1/inbox")).events.length, 1);
  const review = await workflow(author, item + "/actions", { action: "request_review", expected_version: assignment.version });
  await workflow(author, item + "/actions", { action: "approve", expected_version: review.version }, 403);
  const approved = await workflow(editor, item + "/actions", { action: "approve", expected_version: review.version });
  const reviewedEntry = check(await call("/v1/entries/" + draft.id), 200);
  assert.equal((await workflow(editor, item + "?verify=current")).review_verified, true);
  const reopen = { action: "request_changes", expected_version: approved.version, note: "Review the updated draft." };
  await workflow(editor, item + "/actions", reopen, 409);
  check(await call("/v1/entries/" + draft.id, {
    method: "PATCH", body: { title: "Revised fixture draft", body: "Changed native draft content", meta: { review: "changed" } },
  }), 200);
  const database = new DatabaseSync(join(dir, "cms.sqlite"));
  try { database.prepare("UPDATE entries SET updated_at=? WHERE id=?").run(reviewedEntry.updated_at, draft.id); }
  finally { database.close(); }
  const changed = check(await call("/v1/entries/" + draft.id), 200);
  assert.equal(changed.updated_at, reviewedEntry.updated_at);
  assert.notEqual(composeEntryHash(changed), composeEntryHash(reviewedEntry));
  assert.equal((await workflow(editor, item + "?verify=current")).review_verified, false);
  const beforeRejected = check(await call("/v1/entries/" + draft.id + "/revisions"), 200).items.length;
  check(await call("/v1/entries/" + draft.id + "/compose", { method: "PATCH", body: {
    entry: { status: "published" }, expected_updated_at: reviewedEntry.updated_at,
    expected_entry_sha256: composeEntryHash(reviewedEntry),
  } }), 409);
  assert.equal(check(await call("/v1/entries/" + draft.id + "/revisions"), 200).items.length, beforeRejected);
  await workflow(editor, item + "/actions", { action: "publish", expected_version: approved.version }, 409);
  await workflow(author, item + "/actions", reopen, 403);
  const reopened = await workflow(editor, item + "/actions", reopen);
  assert.equal(reopened.stage, "changes_requested");
  assert.equal((await workflow(author, "/v1/inbox")).events[0].action, "request_changes");
  const freshReview = await workflow(author, item + "/actions", { action: "request_review", expected_version: reopened.version });
  assert.equal(freshReview.cms_version, String(changed.updated_at));
  const freshApproval = await workflow(editor, item + "/actions", { action: "approve", expected_version: freshReview.version });
  const instant = Date.now() + 3000;
  const queued = await workflow(editor, item + "/actions", {
    action: "schedule", expected_version: freshApproval.version, at: new Date(instant).toISOString(),
  });
  assert.equal(queued.stage, "queued");
  assert.equal(check(await call("/v1/entries/" + draft.id), 200).status, "scheduled");
  const observedSchedule = await workflow(editor, item + "?verify=current");
  assert.equal(observedSchedule.publication_state, "scheduled");
  assert.equal(observedSchedule.content_verified, true);
  check(await call("/v1/entries/" + draft.id, { token: null }), 404);
  const calendarQuery = new URLSearchParams({ from: new Date(instant - 86_400_000).toISOString(),
    until: new Date(instant + 86_400_000).toISOString() });
  const calendar = await workflow(author, "/v1/calendar?" + calendarQuery + "&stage=queued");
  assert.equal(calendar.assignments.at(0).entry_id, draft.id);
  const inbox = await workflow(author, "/v1/inbox");
  assert.ok(inbox.events.some((event) => event.action === "queued"));
  const stats = check(await call("/v1/abilities/plugin-editorial_workflow/editorial-status/run",
    { method: "POST", body: { input: {} } }), 200);
  assert.deepEqual(stats.result, { assignments: 1, queued: 1 });
  await setTimeout(Math.max(0, instant - Date.now()) + 200);
  check(await call("/v1/entries/scheduler/run", { method: "POST", body: {} }), 200);
  const live = check(await call("/v1/entries/" + draft.id, { token: null }), 200);
  assert.equal(live.status, "published");
  assert.equal(live.title, "Revised fixture draft");
  assert.doesNotMatch(live.meta_json, /reviewer|notes/u);
  const observed = await workflow(author, item + "?verify=current");
  assert.equal(observed.publication_state, "published");
  assert.equal(observed.content_verified, true);
  assert.equal(observed.stage, "queued");
  assert.equal(observed.version, queued.version);
  const synced = await workflow(editor, item + "/actions", { action: "sync", expected_version: queued.version });
  assert.equal(synced.stage, "published");
  const held = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: draft.content_type_key, slug: "blocked-reviewed-schedule", title: "Reviewed hold", body: "Reviewed draft.", status: "draft",
  } }), 201);
  const heldPath = "/v1/entries/" + held.id;
  const due = new Date(Date.now() - 60_000).toISOString();
  const current = check(await call(heldPath), 200);
  check(await call(heldPath + "/compose", { method: "PATCH", body: {
    entry: { status: "scheduled", published_at: due }, expected_entry_sha256: composeEntryHash(current),
    revision_note: "editorial-workflow:fixture-reviewed-hold",
  } }), 200);
  check(await call(heldPath + "/compose", { method: "PATCH", body: { entry: { body: "Revised after review." } } }), 200);
  const legacy = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: draft.content_type_key, slug: "legacy-schedule-fixture", title: "Legacy schedule", body: "Legacy draft.",
    status: "scheduled", published_at: due,
  } }), 201);
  const processed = check(await call("/v1/entries/scheduler/run", { method: "POST", body: {} }), 200);
  assert.ok(processed.published_ids.includes(legacy.id));
  assert.ok(!processed.published_ids.includes(held.id));
  check(await call(heldPath, { token: null }), 404);
  assert.equal(check(await call(heldPath), 200).status, "scheduled");
  const workerEntry = check(await call("/v1/entries", { method: "POST", body: {
    content_type_key: draft.content_type_key, slug: "worker-schedule-fixture", title: "Worker schedule", body: "Ready for the worker.",
    status: "scheduled", published_at: due,
  } }), 201);
  const databasePath = join(dir, "cms.sqlite");
  const schedulerDatabase = new DatabaseSync(databasePath);
  try {
    schedulerDatabase.exec("INSERT INTO background_jobs (job_type,payload_json,status,run_after,created_at,updated_at) VALUES ('scheduler.run','{}','pending',0,0,0)");
  } finally { schedulerDatabase.close(); }
  const worker = execFileSync("bash", ["scripts/process-background-jobs.sh"], {
    cwd: root, env: { ...process.env, CMS_DB_PATH: databasePath }, encoding: "utf8", timeout: 15_000,
  });
  assert.match(worker, /\[COMPLETED\].*scheduler\.run/u);
  check(await call("/v1/entries/" + workerEntry.id, { token: null }), 200);
  check(await call(heldPath, { token: null }), 404);
  console.log("Editorial review, API and worker publication, changed-content blocking and legacy scheduling verified");
} finally {
  if (cms.pid && cms.exitCode === null && cms.signalCode === null) {
    cms.kill("SIGTERM");
    await once(cms, "exit");
  }
  await new Promise((done) => connector.close(done));
  await rm(dir, { recursive: true, force: true });
}
