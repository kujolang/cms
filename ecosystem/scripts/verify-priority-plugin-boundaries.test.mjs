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

import { createBookingServer } from "../packages/bookings/src/server.mjs";
import { createCrmServer } from "../packages/crm/src/server.mjs";
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createLeadServer } from "../packages/lead-manager/src/server.mjs";
import { createMediaServer } from "../packages/media-manager/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";
import { createPrivacyServer } from "../packages/privacy-manager/src/server.mjs";
import { createShippingServer } from "../packages/shipping/src/server.mjs";
import { createTaxServer } from "../packages/taxes/src/server.mjs";
import schedule from "../packages/bookings/examples/schedule.json" with { type: "json" };
import shippingRates from "../packages/shipping/examples/rates.json" with { type: "json" };
import taxRates from "../packages/taxes/examples/rates.json" with { type: "json" };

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

test("operator reports and collection edits reject ambiguous query parameters", async t => {
  const secret = name => "fixture-credential-for-" + name.repeat(8);
  const site = "https://plugin-fixture.example";
  const databasePath = ":memory:";
  const statusBearer = secret("status");
  const cms = key => cmsFixture(t, key);
  const crmOrigin = await cms("crm");
  const scenarios = [
    ["Bookings", createBookingServer({ cmsOrigin: await cms("bookings"), publicOrigin: site, databasePath,
      statusBearer, receiptSecret: secret("receipt"), config: schedule }), session,
      ["GET", "/v1/admin/bookings?stat=pending"], ["GET", "/v1/availability?service=one&service=two"]],
    ["CRM", createCrmServer({ cmsOrigin: crmOrigin, databasePath, statusBearer,
      ingestBearer: secret("intake"), receiptSecret: secret("receipt") }), session,
      ["GET", "/v1/contacts?name=first&name=second"]],
    ["Events", createEventsServer({ cmsOrigin: await cms("events"), databasePath, statusBearer }), session,
      ["GET", "/v1/admin/events/1/registrations?view=details&view=schedule"],
      ["GET", "/v1/events?from=2026-12-01&from=2026-12-02"]],
    ["Lead Manager", createLeadServer({ cmsOrigin: await cms("lead_manager"), crmOrigin, publicOrigin: site, databasePath,
      statusBearer, crmBearer: secret("crm"), formsBearer: secret("forms"), receiptSecret: secret("receipt") }), session,
      ["GET", "/v1/leads?state=new&state=closed"]],
    ["Media Manager", createMediaServer({ cmsOrigin: await cms("media_manager"), databasePath, statusBearer }), session,
      ["DELETE", "/v1/collections/guide?expected_version=1&expected_version=2"],
      ["GET", "/v1/collections?media_id=0x10"]],
    ["Privacy Manager", createPrivacyServer({ cmsOrigin: await cms("privacy_manager"), databasePath,
      statusBearer, retentionSecret: secret("retention") }), session,
      ["GET", "/v1/requests?stats=pending"]],
    ["Shipping", createShippingServer({ cmsOrigin: await cms("shipping"), commerceOrigin: crmOrigin,
      databasePath, lookupBearer: secret("lookup"), rates: shippingRates }), session,
      ["GET", "/v1/shipments?state=pending&state=packed"]],
    ["Taxes", createTaxServer({ cmsOrigin: await cms("taxes"), databasePath, bearer: statusBearer, rates: taxRates }),
      { Authorization: "Bearer " + statusBearer }, ["GET", "/v1/records?currency=USD&currency=CAD"]],
  ];
  for (const [name, server, headers, ...requests] of scenarios) {
    const base = await bind(t, server);
    for (const [method, path] of requests) {
      const reply = await fetch(base + path, { method, headers });
      assert.equal(reply.status, 400, name + " " + path + " " + await reply.text());
    }
    if (name === "CRM") {
      const reply = await fetch(base + "/v1/contacts?tags=new&tags=prospect", { headers });
      assert.equal(reply.status, 200, "The CRM still accepts repeated, distinct tags");
      await reply.json();
    }
  }
});

test("Newsletter asks the reader for a single confirmation token", async t => {
  const cms = await cmsFixture(t, "newsletter");
  const base = await bind(t, createNewsletterServer({ cmsOrigin: cms, publicOrigin: cms, databasePath: ":memory:",
    adminBearer: "newsletter-admin-fixture".repeat(2), linkSecret: "newsletter-link-fixture".repeat(2),
    workerSeconds: 0, deliver: async () => {} }));
  const token = "a".repeat(80);
  const valid = await fetch(base + "/confirm?token=" + token);
  assert.equal(valid.status, 200);
  await valid.text();
  const ambiguous = await fetch(base + "/confirm?token=" + token + "&token=" + token);
  assert.equal(ambiguous.status, 400);
  await ambiguous.text();
});
