import assert from "node:assert/strict";
import { test } from "node:test";
import { analyticsServer } from "../src/server.mjs";
import { track } from "../src/client.mjs";

const site = "https://workshop.example";
const bearer = "analytics-test-administration-fixture";

test("records only allowlisted aggregate dimensions and protects reports", async t => {
  let now = Date.parse("2026-01-12T01:00:00Z");
  const server = analyticsServer({
    siteOrigin: site, adminBearer: bearer, databasePath: ":memory:", retentionDays: 2, now: () => now,
    allowedPaths: ["/articles", "/subscribe"], allowedEvents: ["page_view", "newsletter_signup"],
    allowedCampaigns: ["spring"], allowedReferrers: ["partner.example"],
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (body, headers) => fetch(base + "/v1/events", {
    method: "POST", headers: { Origin: site, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const report = () => fetch(base + "/v1/report", { headers: { Authorization: `Bearer ${bearer}` } }).then(result => result.json());
  const page = { event: "page_view", path: "/articles", campaign: "spring", referrer: "partner.example" };
  assert.equal((await send(page)).status, 204);
  assert.equal((await send(page)).status, 204);
  assert.equal((await send({ event: "newsletter_signup", path: "/subscribe", campaign: "unlisted", referrer: "unlisted.example" })).status, 204);
  assert.equal((await send({ ...page, path: "/forbidden" })).status, 422);
  assert.equal((await send({ ...page, email: "fixture@example.test" })).status, 400);
  assert.equal((await send(page, { "Sec-GPC": "1" })).status, 403);
  assert.equal((await send(page, { Origin: "https://other.example" })).status, 403);
  assert.equal((await fetch(base + "/v1/report")).status, 401);
  const rows = (await report()).rows;
  assert.equal(rows[0].count, 2);
  assert.equal(rows[0].campaign, "spring");
  assert.equal(rows[1].campaign, "");
  assert.equal(rows[1].referrer, "");
  now += 2 * 86_400_000;
  assert.deepEqual((await report()).rows, []);
});

test("browser client gates on consent and removes identifying URL data", async () => {
  let captured;
  const options = { page: site + "/articles?utm_campaign=spring&email=ignored#secret",
    referrer: "https://partner.example/path?ignored", policy: {},
    paths: ["/articles"], campaigns: ["spring"], referrers: ["partner.example"],
    fetcher: async (url, input) => { captured = [url.href, input]; return new Response(null, { status: 204 }); } };
  assert.equal(await track("page_view", options), false);
  assert.equal(await track("page_view", { ...options, consent: true, policy: { globalPrivacyControl: true } }), false);
  assert.equal(await track("page_view", { ...options, consent: true, endpoint: "https://other.example/analytics" }), false);
  assert.equal(await track("page_view", { ...options, consent: true }), true);
  assert.deepEqual(JSON.parse(captured[1].body), {
    event: "page_view", path: "/articles", campaign: "spring", referrer: "partner.example",
  });
  assert.equal(captured[1].credentials, "omit");
});
