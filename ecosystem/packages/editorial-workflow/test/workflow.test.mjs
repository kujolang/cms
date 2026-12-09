import assert from "node:assert/strict";
import test from "node:test";
import { openWorkflow, WorkflowError } from "../src/workflow.mjs";

const root = { id: 1, status: "active", permissions: ["*"] };
const author = { id: 2, status: "active", permissions: ["entries.edit_own"] };
const editor = { id: 3, status: "active", permissions: ["cms.write"] };
const outsider = { id: 4, status: "active", permissions: ["entries.edit_own"] };
const fixedTime = Date.UTC(2026, 11, 9, 12);
const tomorrow = new Date(fixedTime + 86_400_000).toISOString();

function fixture(t) {
  let current = { id: 1, status: "draft", updated_at: "r1" };
  let failedAfterCommit = false;
  let composeError = false;
  const revisions = [];
  const cms = async (_token, path, { body } = {}) => {
    if (path === "/v1/users/2") return author;
    if (path === "/v1/users/3") return editor;
    if (path === "/v1/entries/1") return current;
    if (path === "/v1/entries/1/revisions?limit=50") return { items: revisions };
    if (path === "/v1/entries/1/compose") {
      if (composeError) throw new WorkflowError(409, "locked");
      assert.equal(body.expected_updated_at, current.updated_at);
      current = { ...current, ...body.entry, updated_at: "r3" };
      revisions.push(body);
      if (failedAfterCommit) throw new Error("Response lost");
      return { entry: current };
    }
    throw new Error("Unexpected CMS request " + path);
  };
  const workflow = openWorkflow({ databasePath: ":memory:", now: () => fixedTime, cms });
  t.after(() => workflow.close());
  const assign = (actor = root) => workflow.assign(actor, "session", { entry_id: 1, assignee_id: 2, reviewer_id: 3 });
  const action = (actor, expected_version, operation, values = {}) => workflow.action(actor, "session", 1,
    { expected_version, action: operation, ...values });
  return { workflow, assign, action, revisions, set(values) { current = { ...current, ...values }; },
    loseResponse() { failedAfterCommit = true; }, failWrite() { composeError = true; } };
}

test("separate people request, approve and schedule a draft; calendar and inbox scope follow assignments", async (t) => {
  const { workflow, assign, action } = fixture(t);
  await assert.rejects(assign(editor), { status: 403 });
  assert.equal((await assign()).stage, "writing");
  assert.throws(() => workflow.get(outsider, 1), { status: 404 });
  assert.equal((await action(author, 1, "request_review")).stage, "review_requested");
  await assert.rejects(action(author, 2, "approve"), { status: 403 });
  await assert.rejects(action(editor, 1, "approve"), { status: 409 });
  assert.equal((await action(editor, 2, "approve")).stage, "approved");
  const queued = await action(editor, 3, "schedule", { at: tomorrow });
  assert.equal(queued.stage, "queued");
  assert.equal(queued.run_at, tomorrow);
  assert.equal(workflow.calendar(editor, "2026-12-09", "2026-12-11")[0].entry_id, 1);
  assert.deepEqual(workflow.calendar(outsider, "2026-12-09", "2026-12-11"), []);
  assert.ok(workflow.inbox(author).some((event) => event.action === "queued"));
  assert.equal(workflow.inbox(editor).at(0).action, "request_review");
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
  app.set({ updated_at: "r2.1" });
  await assert.rejects(app.action(editor, 5, "publish"), { status: 409 });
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
