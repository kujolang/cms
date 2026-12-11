import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createCommentsServer } from "../packages/comments/src/server.mjs";
import { createContentImporter } from "../packages/content-importer/src/server.mjs";
import { createEditorialServer } from "../packages/editorial-workflow/src/server.mjs";
import { createJobBoardServer } from "../packages/job-board/src/server.mjs";

const session = { Authorization: "Bearer cms_session_" + "a".repeat(64) };
async function bind(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}
function cmsFixture(t, key, { badProfile = false } = {}) {
  return bind(t, createServer((request, response) => {
    if (badProfile && request.url === "/v1/auth/me") return response.end(JSON.stringify({ ok: false }));
    const data = request.url === "/v1/auth/me"
      ? { authenticated: true, user: { id: 1, status: "active", permissions: ["*"] } }
      : { plugins: [{ status: "active", manifest: { key } }] };
    response.end(JSON.stringify({ ok: true, data }));
  }));
}

test("Editorial Workflow refuses duplicate queries and invalid CMS success envelopes", async t => {
  const config = { databasePath: ":memory:", serviceBearer: "workflow-fixture-bearer".repeat(2) };
  const cms = await cmsFixture(t, "editorial_workflow");
  const base = await bind(t, createEditorialServer({ cmsOrigin: cms, ...config }));
  const inbox = await fetch(base + "/v1/inbox?limit=1&limit=2", { headers: session });
  assert.equal(inbox.status, 400);
  await inbox.json();
  const malformed = await cmsFixture(t, "editorial_workflow", { badProfile: true });
  const faulty = await bind(t, createEditorialServer({ cmsOrigin: malformed, ...config }));
  const reply = await fetch(faulty + "/v1/inbox", { headers: session });
  assert.equal(reply.status, 503);
  await reply.json();
});

test("Content Importer advertises closure when a staged upload exceeds its limit", async t => {
  const cms = await cmsFixture(t, "content_importer");
  const base = await bind(t, createContentImporter({ cmsOrigin: cms }));
  const reply = await fetch(base + "/v1/preview", { method: "POST", body: "x".repeat(1024 * 1024 + 1),
    headers: { ...session, "Content-Type": "application/json" } });
  assert.equal(reply.status, 413);
  assert.equal(reply.headers.get("connection"), "close");
  await reply.json();
});

test("Comments and Job Board reject ambiguous or misspelled protected filters", async t => {
  const cms = await cmsFixture(t, "comments");
  const comments = await bind(t, createCommentsServer({ cmsOrigin: cms, databasePath: ":memory:" }));
  const queue = await fetch(comments + "/v1/moderation?state=pending&state=hidden", { headers: session });
  assert.equal(queue.status, 400);
  await queue.json();
  const jobsCms = await cmsFixture(t, "job_board");
  const jobs = await bind(t, createJobBoardServer({ cmsOrigin: jobsCms, databasePath: ":memory:",
    statusBearer: "fixture-job-status".repeat(3), noticeVersion: "v1", noticeText: "Fixture application notice." }));
  const board = await fetch(jobs + "/v1/admin/jobs/1/applications?stats=received", { headers: session });
  assert.equal(board.status, 400);
  await board.json();
});

test("Accessibility CLI rejects empty RGB channels", async () => {
  const exec = promisify(execFile);
  const cli = fileURLToPath(new URL("../packages/accessibility/src/cli.mjs", import.meta.url));
  await assert.rejects(exec(process.execPath, [cli, "contrast", "255,,255", "0,0,0"]), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /explicit decimal RGB channels/u);
    return true;
  });
});
