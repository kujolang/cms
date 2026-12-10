import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { openApplications, publicEmployer, publicJob, submission } from "../src/jobs.mjs";

const current = Date.parse("2026-12-09T12:00:00Z");
const jobData = { schema: "kujo.cms.job-board/v1", closes_at: "2026-12-10T12:00:00Z", employer_slug: "north-shore",
  workplace: "remote", employment: "full-time", location: "Detroit" };
const rawJob = { id: 1, slug: "job", status: "published", content_type_key: "job_listing", title: "Designer",
  meta_json: JSON.stringify({ job_board: jobData, secret: "opaque" }) };

test("requires published and unexpired typed entries and emits only public metadata", () => {
  assert.equal(publicJob(rawJob, current).title, "Designer");
  assert.equal(publicJob(rawJob, Date.parse(jobData.closes_at)), null);
  assert.equal(publicJob({ ...rawJob, status: "draft" }, current), null);
  const badCalendar = { ...rawJob, meta_json: JSON.stringify({ job_board: { ...jobData, closes_at: "2027-02-30T12:00:00Z" } }) };
  assert.equal(publicJob(badCalendar, current), null);
  const employer = publicEmployer({ ...rawJob, content_type_key: "employer_profile", meta_json: JSON.stringify({ employer: {
    schema: "kujo.cms.employer/v1", industry: "Design", location: "Detroit", website: "javascript:alert(1)" } }) });
  assert.equal(employer.website, null);
  assert.ok(!JSON.stringify(publicJob(rawJob, current)).includes("opaque"));
});

test("validates explicit current consent and rejects unsupported applicant data", () => {
  const input = { name: "Fictitious Person", email: "Example@Example.test", message: "Fictitious application", request_id: randomUUID(),
    consent: true, notice_version: "applications-v1" };
  assert.equal(submission(input, "applications-v1").email, "example@example.test");
  assert.throws(() => submission(input, "applications-v2"), { status: 422 });
  assert.throws(() => submission({ ...input, consent: false }, "applications-v1"), { status: 422 });
  assert.throws(() => submission({ ...input, email: "broken" }, "applications-v1"), { status: 422 });
});

test("scopes workflow, rejects conflicting replays and purges only the named expired job", () => {
  let time = current;
  const store = openApplications({ path: ":memory:", days: 1, now: () => time });
  const admin = { id: 4, permissions: ["*"] };
  const editor = { id: 5, permissions: ["cms.write"] };
  const viewer = { id: 6, permissions: ["cms.read"] };
  const input = { name: "Fictitious Person", email: "example@example.test", message: "Fixture text", request_id: randomUUID(), notice: "v1" };
  try {
    const { receipt } = store.apply(1, input);
    assert.deepEqual(store.apply(1, input), { receipt });
    assert.throws(() => store.apply(1, { ...input, message: "changed" }), { status: 409 });
    store.apply(2, input);
    assert.throws(() => store.list(editor, 1, 0), { status: 404 });
    store.grant(admin, 1, editor.id, true);
    store.grant(admin, 1, viewer.id, true);
    assert.throws(() => store.list(viewer, 1, 0), { status: 403 });
    assert.throws(() => store.list(editor, 2, 0), { status: 404 });
    assert.throws(() => store.update(editor, 1, receipt, { expected_version: 1, status: "hired" }), { status: 422 });
    assert.equal(store.update(editor, 1, receipt, { expected_version: 1, status: "reviewing" }).reviewed_by, editor.id);
    assert.equal(store.list(editor, 1, 0, "reviewing").items[0].id, receipt);
    assert.deepEqual(store.list(editor, 1, 0, "received").items, []);
    assert.throws(() => store.list(editor, 1, 0, "invalid"), { status: 400 });
    assert.equal(store.overview(editor, 1).counts.reviewing, 1);
    assert.equal(store.overview(editor, 1).total, 1);
    assert.throws(() => store.list(editor,1,0,null,51), {status:400});
    store.apply(1, {...input,request_id:randomUUID()});
    const smaller = store.list(editor,1,0,null,1);
    assert.equal(smaller.items.length,1);
    assert.equal(smaller.next_offset,1);
    assert.throws(() => store.overview(editor, 2), { status: 404 });
    assert.throws(() => store.update(editor, 1, receipt, { expected_version: 1, status: "rejected" }), { status: 409 });
    assert.throws(() => store.retain(editor, 1, true), { status: 403 });
    time += 86_400_000;
    assert.equal(store.overview(editor, 1).total, 0);
    assert.deepEqual(store.list(editor, 1, 0).items, []);
    assert.deepEqual(store.retain(admin, 1, false), { job_id: 1, expired: 2, removed: 0 });
    assert.deepEqual(store.retain(admin, 1, true), { job_id: 1, expired: 2, removed: 2 });
    assert.equal(store.retain(admin, 2, false).expired, 1);
  } finally { store.close(); }
});
