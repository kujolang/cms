import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { composeEntryHash, openWorkflow, WorkflowError } from "../src/workflow.mjs";

const root = { id: 1, status: "active", permissions: ["*"] };
const author = { id: 2, status: "active", permissions: ["entries.edit_own"] };
const editor = { id: 3, status: "active", permissions: ["cms.write"] };
const outsider = { id: 4, status: "active", permissions: ["entries.edit_own"] };
const fixedTime = Date.UTC(2026, 11, 9, 12);
const tomorrow = new Date(fixedTime + 86_400_000).toISOString();

function fixture(t, databasePath = ":memory:") {
  let current = { id: 1, status: "draft", updated_at: "r1", body: "Draft text", meta_json: '{"tag":"review"}',
    terms: [{ id: 2 }, { id: 1 }] };
  let failedAfterCommit = false;
  let composeError = false;
  const revisions = [];
  const cms = async (_token, path, { body } = {}) => {
    if (path === "/v1/users/2") return author;
    if (path === "/v1/users/3") return editor;
    if (path === "/v1/entries/1") return current;
    if (path === "/v1/extensions/contracts") return { content_workflow: { compose_entry_guard: "sha256/v1" } };
    if (path === "/v1/entries/1/revisions?limit=50") return { items: revisions };
    if (path === "/v1/entries/1/compose") {
      if (composeError) throw new WorkflowError(409, "locked");
      assert.equal(body.expected_updated_at, current.updated_at);
      assert.equal(body.expected_entry_sha256, composeEntryHash(current));
      current = { ...current, ...body.entry, updated_at: "r3" };
      revisions.push(body);
      if (failedAfterCommit) throw new Error("Response lost");
      return { entry: current };
    }
    throw new Error("Unexpected CMS request " + path);
  };
  const workflow = openWorkflow({ databasePath, now: () => fixedTime, cms });
  t.after(() => workflow.close());
  const assign = (actor = root) => workflow.assign(actor, "session", { entry_id: 1, assignee_id: 2, reviewer_id: 3 });
  const action = (actor, expected_version, operation, values = {}) => workflow.action(actor, "session", 1,
    { expected_version, action: operation, ...values });
  return { workflow, assign, action, revisions, set(values) { current = { ...current, ...values }; },
    loseResponse() { failedAfterCommit = true; }, failWrite() { composeError = true; } };
}

test("separate people request, approve and schedule a draft; calendar and inbox scope follow assignments", async (t) => {
  const { workflow, assign, action, set } = fixture(t);
  await assert.rejects(assign(editor), { status: 403 });
  assert.equal((await assign()).stage, "writing");
  assert.deepEqual(workflow.inbox(author).map(item => item.action), ["assigned"]);
  assert.deepEqual(workflow.inbox(editor).map(item => item.action), ["review_assigned"]);
  assert.deepEqual(workflow.inbox(outsider), []);
  await assert.rejects(assign(), { status: 409 });
  assert.equal(workflow.inbox(editor).length, 1);
  assert.throws(() => workflow.get(outsider, 1), { status: 404 });
  assert.equal((await action(author, 1, "request_review")).stage, "review_requested");
  await assert.rejects(action(author, 2, "approve"), { status: 403 });
  await assert.rejects(action(editor, 1, "approve"), { status: 409 });
  assert.equal((await action(editor, 2, "approve")).stage, "approved");
  await assert.rejects(action(editor, 3, "schedule", { at: tomorrow.slice(0, -1) }), { status: 400 });
  await assert.rejects(action(editor, 3, "schedule", { at: "2027-02-30T12:00:00Z" }), { status: 400 });
  const queued = await action(editor, 3, "schedule", { at: tomorrow });
  assert.equal(queued.stage, "queued");
  assert.equal(queued.run_at, tomorrow);
  assert.equal(workflow.calendar(editor, "2026-12-09", "2026-12-11")[0].entry_id, 1);
  assert.deepEqual(workflow.calendar(outsider, "2026-12-09", "2026-12-11"), []);
  assert.ok(workflow.inbox(author).some((event) => event.action === "queued"));
  assert.equal(workflow.inbox(editor).at(0).action, "request_review");
  assert.equal((await workflow.getVerified(editor, "session", 1)).publication_state, "scheduled");
  set({ status: "published", updated_at: "native-scheduler" });
  const verified = await workflow.getVerified(author, "session", 1);
  assert.equal(verified.publication_state, "published");
  assert.equal(verified.stage, "queued");
  assert.equal(verified.version, queued.version);
  assert.equal((await action(editor, queued.version, "sync")).stage, "published");
  await assert.rejects(workflow.getVerified(outsider, "session", 1), { status: 404 });
});

test("changing a draft invalidates its previous review and the assigned reviewer can request a new one", async (t) => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  app.set({ updated_at: "r2" });
  await assert.rejects(app.action(editor, 2, "approve"), { status: 409 });
  await app.action(editor, 2, "request_changes", { note: "Check the opening sentence." });
  await app.action(author, 3, "request_review");
  await app.action(editor, 4, "approve");
  await assert.rejects(app.action(editor, 5, "request_changes"), { status: 409 });
  app.set({ body: "Edited at the same timestamp", meta_json: '{"tag":"changed"}' });
  await assert.rejects(app.action(editor, 5, "publish"), { status: 409 });
  await assert.rejects(app.action(author, 5, "request_changes"), { status: 403 });
  const reopened = await app.action(editor, 5, "request_changes", { note: "Review the changed draft." });
  assert.equal(reopened.stage, "changes_requested");
  assert.equal(app.workflow.inbox(author)[0].action, "request_changes");
  const reviewed = await app.action(author, reopened.version, "request_review");
  assert.equal(reviewed.cms_version, "r2");
  const approved = await app.action(editor, reviewed.version, "approve");
  assert.equal((await app.action(editor, approved.version, "publish")).stage, "published");
  assert.equal(app.revisions[0].expected_updated_at, "r2");
});

test("recovers an uncertain native publish by its recorded CMS revision without a duplicate write", async (t) => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  app.loseResponse();
  await assert.rejects(app.action(editor, 3, "publish"), /Response lost/u);
  assert.equal(app.workflow.get(editor, 1).stage, "applying");
  await assert.rejects(app.action(editor, 4, "reset"), { status: 409 });
  const recovered = await app.action(editor, 4, "retry");
  assert.equal(recovered.stage, "published");
  assert.equal(app.revisions.length, 1);
});

test("failed native write can be reset when the approved draft is unchanged", async (t) => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  app.failWrite();
  await assert.rejects(app.action(editor, 3, "schedule", { at: tomorrow }), { status: 409 });
  assert.equal((await app.action(editor, 4, "reset")).stage, "approved");
});

test("an outstanding legacy approval cannot publish until renewed", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kujo-editorial-legacy-"));
  const file = join(directory, "workflow.db");
  const app = fixture(t, file);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  const database = new DatabaseSync(file);
  try { database.exec("DELETE FROM review_fingerprints"); }
  finally { database.close(); }
  assert.equal((await app.workflow.getVerified(editor, "session", 1)).review_verified, false);
  await assert.rejects(app.action(editor, 3, "publish"), { status: 409 });
  assert.equal(app.revisions.length, 0);
  const reopened = await app.action(editor, 3, "request_changes");
  assert.equal(reopened.stage, "changes_requested");
  const reviewed = await app.action(author, reopened.version, "request_review");
  const approved = await app.action(editor, reviewed.version, "approve");
  assert.equal((await app.action(editor, approved.version, "publish")).stage, "published");
});

test("editorial lists support stage and role filters without relaxing assignment visibility", async t => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  assert.equal(app.workflow.list(editor, { stage: "review_requested" }).length, 1);
  assert.deepEqual(app.workflow.list(editor, { stage: "writing" }), []);
  assert.throws(() => app.workflow.list(editor, { stage: "other" }), { status: 400 });
  assert.equal(app.workflow.list(author, { role: "writer" }).length, 1);
  assert.equal(app.workflow.list(editor, { role: "reviewer" }).length, 1);
  assert.deepEqual(app.workflow.list(editor, { role: "writer" }), []);
  assert.deepEqual(app.workflow.list(outsider, { role: "reviewer", stage: "review_requested" }), []);
});

test("inbox cursor returns older events for the current recipient only", async t => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  const page = app.workflow.inbox(editor, undefined, 1);
  assert.deepEqual(page.map(event => event.action), ["request_review"]);
  assert.deepEqual(app.workflow.inbox(editor, page[0].id).map(event => event.action), ["review_assigned"]);
  assert.deepEqual(app.workflow.inbox(outsider, page[0].id), []);
  assert.throws(() => app.workflow.inbox(editor, 0), { status: 400 });
});

test("calendar filters stage and verified queued state flags native schedule drift", async t => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  await app.action(editor, 3, "schedule", { at: tomorrow });
  assert.equal(app.workflow.calendar(editor, "2026-12-09", "2026-12-11", "queued").length, 1);
  assert.deepEqual(app.workflow.calendar(editor, "2026-12-09", "2026-12-11", "published"), []);
  app.set({ published_at: new Date(Date.parse(tomorrow) + 3600_000).toISOString() });
  const verified = await app.workflow.getVerified(editor, "session", 1);
  assert.equal(verified.publication_state, "requires_review");
  assert.equal(verified.stage, "queued");
  assert.equal(verified.version, 5);
});

test("sync does not certify a native publication from a changed scheduled date", async t => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  const queued = await app.action(editor, 3, "schedule", { at: tomorrow });
  const published_at = new Date(Date.parse(tomorrow) + 3600_000).toISOString();
  for (const status of ["scheduled", "published"]) {
    app.set({ status, published_at });
    assert.equal((await app.workflow.getVerified(editor, "session", 1)).publication_state, "requires_review");
    await assert.rejects(app.action(editor, queued.version, "sync"), { status: 409 });
    assert.equal(app.workflow.get(editor, 1).stage, "queued");
  }
  app.set({ status: "published", published_at: tomorrow });
  assert.equal((await app.action(editor, queued.version, "sync")).stage, "published");
});

test("queued observations and sync verify approved content through the native status transition", async t => {
  const app = fixture(t);
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  const queued = await app.action(editor, 3, "schedule", { at: tomorrow });
  assert.equal((await app.workflow.getVerified(editor, "session", 1)).content_verified, true);
  for (const status of ["scheduled", "published"]) {
    app.set({ status, body: "Content edited after review" });
    const observation = await app.workflow.getVerified(editor, "session", 1);
    assert.equal(observation.publication_state, "requires_review");
    assert.equal(observation.content_verified, false);
    await assert.rejects(app.action(editor, queued.version, "sync"), { status: 409 });
  }
  app.set({ body: "Draft text", terms: [{ id: 1 }, { id: 2 }] });
  const publication = await app.workflow.getVerified(editor, "session", 1);
  assert.equal(publication.content_verified, true);
  assert.equal(publication.publication_state, "published");
  assert.equal((await app.action(editor, queued.version, "sync")).stage, "published");
});

test("legacy queued records retain schedule checks with explicit content verification status", async t => {
  const directory = mkdtempSync(join(tmpdir(), "kujo-editorial-schedule-legacy-"));
  const file = join(directory, "workflow.db");
  const app = fixture(t, file);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await app.assign();
  await app.action(author, 1, "request_review");
  await app.action(editor, 2, "approve");
  const queued = await app.action(editor, 3, "schedule", { at: tomorrow });
  const database = new DatabaseSync(file);
  try { database.exec("DELETE FROM scheduled_content_fingerprints"); }
  finally { database.close(); }
  app.set({ status: "published" });
  const observed = await app.workflow.getVerified(editor, "session", 1);
  assert.equal(observed.publication_state, "published");
  assert.equal(observed.content_verified, false);
  assert.equal((await app.action(editor, queued.version, "sync")).stage, "published");
});


test("only the assigned reviewer can reopen a queued entry returned to draft", async t => {
  const { assign, action, set, workflow } = fixture(t);
  await assign();
  await action(author, 1, "request_review");
  await action(editor, 2, "approve");
  const queued = await action(editor, 3, "schedule", { at: tomorrow });
  await assert.rejects(action(editor, queued.version, "request_changes"), { status: 409 });
  set({ status: "draft", body: "New draft", updated_at: "r4" });
  await assert.rejects(action(author, queued.version, "request_changes"), { status: 403 });
  const reopened = await action(editor, queued.version, "request_changes");
  assert.equal(reopened.stage, "changes_requested");
  assert.equal(reopened.run_at, null);
  assert.equal(workflow.stats().queued, 0);
  assert.equal((await action(author, reopened.version, "request_review")).cms_version, "r4");
});
