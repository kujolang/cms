import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createMediaServer } from "../packages/media-manager/src/server.mjs";
import { createJobBoardServer } from "../packages/job-board/src/server.mjs";

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

const bearer = "fixture-status-bearer".repeat(3);
async function cms(t, key, respond) {
  return listen(t, createServer((request, response) => {
    const url = new URL(request.url, "http://fixture.test");
    const data = url.pathname === "/v1/extensions/catalog"
      ? { plugins: [{ status: "active", manifest: { key } }] }
      : url.pathname === "/v1/auth/me"
        ? { authenticated: true, user: { id: 1, status: "active", permissions: ["*"] } }
        : respond(url);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, data }));
  }));
}

test("standalone date parsers agree on leap days, offsets, and time zone requirements", async () => {
  for (const key of ["affiliate-manager", "bookings", "editorial-workflow", "events", "lead-manager", "newsletter"]) {
    const { parseIsoInstant } = await import("../packages/" + key + "/src/iso-instant.mjs");
    assert.equal(parseIsoInstant("2028-02-29T04:30+05:30"), Date.UTC(2028, 1, 28, 23), key);
    assert.equal(parseIsoInstant("2028-02-29", { allowDate: true }), Date.UTC(2028, 1, 29), key);
    for (const value of ["2027-02-29", "2028-02-30T04:30Z", "2028-02-29T04:30", "2028-02-29T04:30+24:00", "2028-02-29T24:00Z"]) {
      assert.ok(Number.isNaN(parseIsoInstant(value, { allowDate: true })), key + " " + value);
    }
    assert.ok(Number.isNaN(parseIsoInstant("2028-02-29")), key);
  }
});

test("media pages preserve Unicode labels and direct callers past empty filtered pages", async t => {
  const protectedSession = { Authorization: "Bearer cms_session_" + "a".repeat(64) };
  const cmsOrigin = await cms(t, "media_manager", url => {
    const offset = Number(url.searchParams.get("offset"));
    return { total: 2, items: [{ id: offset + 1, filename: "poster.png", mime_type: "image/png",
      meta_json: JSON.stringify({ title: offset === 0 ? "Unrelated" : "ÉTÉ" }) }] };
  });
  const base = await listen(t, createMediaServer({ cmsOrigin, databasePath: ":memory:", statusBearer: bearer }));
  const path = "/v1/media?q=" + encodeURIComponent("été");
  const first = await fetch(base + path, { headers: protectedSession });
  assert.equal(first.status, 200);
  const page = await first.json();
  assert.deepEqual(page.items, []);
  assert.equal(page.next_offset, 1);
  const second = await fetch(base + path + "&offset=" + page.next_offset, { headers: protectedSession });
  assert.equal(second.status, 200);
  const match = await second.json();
  assert.equal(match.items[0].title, "ÉTÉ");
  assert.equal(match.next_offset, null);
});

test("event windows exclude the exact end boundary and reject impossible dates", async t => {
  const row = (id, starts_at, ends_at) => ({ id, slug: "event-" + id, title: "Fixture event", status: "published", content_type_key: "event",
    meta_json: JSON.stringify({ event: { starts_at, ends_at, capacity: 5, venue: { name: "Fixture venue" } } }) });
  const items = [row(1, "2028-02-28T23:30Z", "2028-02-29T00:00Z"), row(3, "2028-02-29T00:00Z", "2028-02-29T01:00Z"),
    row(2, "2028-02-29T00:00Z", "2028-02-29T01:00Z")];
  const cmsOrigin = await cms(t, "events", () => ({ total: items.length, items }));
  const base = await listen(t, createEventsServer({ cmsOrigin, databasePath: ":memory:", statusBearer: bearer }));
  const success = await fetch(base + "/v1/events?from=2028-02-29&until=2028-03-01");
  assert.equal(success.status, 200);
  assert.deepEqual((await success.json()).events.map(event => event.id), [2, 3]);
  const invalid = await fetch(base + "/v1/events?from=2028-02-30&until=2028-03-02");
  assert.equal(invalid.status, 400);
  await invalid.json();
});

test("job search matches canonically equivalent spelling and keeps the published title", async t => {
  const shared = { id: 1, status: "published" };
  const job = { ...shared, slug: "editor", title: "Éditeur", content_type_key: "job_listing", meta_json: JSON.stringify({ job_board: {
    schema: "kujo.cms.job-board/v1", employer_slug: "studio", employment: "full-time", workplace: "remote", location: "Montréal",
    closes_at: "2028-03-01T12:00:00Z",
  } }) };
  const employer = { ...shared, slug: "studio", title: "Studio", content_type_key: "employer_profile", meta_json: JSON.stringify({ employer: {
    schema: "kujo.cms.employer/v1", industry: "Publishing", location: "Montréal",
  } }) };
  const cmsOrigin = await cms(t, "job_board", url => ({
    total: 1, items: [url.searchParams.get("content_type") === "job_listing" ? job : employer],
  }));
  const base = await listen(t, createJobBoardServer({ cmsOrigin, publicOrigin: "https://fixture.test", statusBearer: bearer,
    databasePath: ":memory:", noticeText: "Fixture privacy notice.", now: () => Date.UTC(2028, 1, 29) }));
  const response = await fetch(base + "/v1/jobs?q=" + encodeURIComponent("ÉDITEUR"));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items[0].title, "Éditeur");
});
