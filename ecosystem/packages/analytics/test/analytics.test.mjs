import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { analyticsServer } from "../src/server.mjs";
import { track } from "../src/client.mjs";

const site = "https://workshop.example";
const bearer = "analytics-test-administration-fixture";
const exec = promisify(execFile);

test("the hourly sweep removes expired counts while the connector is idle", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const scratch = await mkdtemp(join(tmpdir(), "cms-analytics-"));
  const databasePath = join(scratch, "counts.sqlite");
  let now = Date.parse("2026-01-12T23:30:00Z");
  const server = analyticsServer({
    siteOrigin: site, adminBearer: bearer, databasePath, retentionDays: 1, now: () => now,
    allowedPaths: ["/articles"], allowedEvents: ["page_view"],
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(scratch, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/v1/events`;
  const record = async () => fetch(url, {
    method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
    body: JSON.stringify({ event: "page_view", path: "/articles" }),
  });
  assert.equal((await record()).status, 204);
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database.prepare("SELECT day FROM daily ORDER BY day");
    const previous = rows.get().day;
    now += 3_600_000;
    t.mock.timers.tick(3_600_000);
    assert.deepEqual(rows.all(), []);
    assert.equal((await record()).status, 204);
    t.mock.timers.tick(3_600_000);
    assert.equal(rows.get().day, previous + 1);
  } finally { database.close(); }
});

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
  const dashboard = await fetch(base + "/admin");
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.headers.get("content-security-policy"), /frame-ancestors 'none'/u);
  assert.match(await dashboard.text(), /Event reports/u);
  assert.equal((await fetch(base + "/assets/analytics-dashboard.mjs")).status, 200);
  assert.equal((await fetch(base + "/v1/report/breakdown", {
    headers: { Origin: "https://unrelated.example", Authorization: `Bearer ${bearer}` },
  })).status, 401);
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

test("browser consent is checked on each event and fails closed on withdrawal, expiration or lookup error", async () => {
  let permission = "missing";
  let checks = 0;
  let sent = 0;
  const options = { page: "https://example.test/", policy: {},
    consent: async () => {
      checks++;
      if (permission === "unavailable") throw new Error("Consent source unavailable");
      return permission === "granted";
    },
    fetcher: async () => { sent++; return { ok: true }; },
  };
  assert.equal(await track("page_view", options), false);
  assert.equal(await track("page_view", { ...options, consent: false, page: "invalid URL" }), false);
  permission = "granted";
  assert.equal(await track("page_view", options), true);
  permission = "expired";
  assert.equal(await track("page_view", options), false);
  permission = "withdrawn";
  assert.equal(await track("page_view", options), false);
  permission = "unavailable";
  assert.equal(await track("page_view", options), false);
  assert.equal(await track("page_view", { ...options, policy: { globalPrivacyControl: true } }), false);
  assert.equal(checks, 5);
  assert.equal(sent, 1);
});

test("the same bounded breakdown is available by API and CLI with a report bearer", async t => {
  let now = Date.parse("2026-02-27T23:00:00Z");
  const reportBearer = "analytics-reporting-only-test-fixture";
  const server = analyticsServer({ siteOrigin: site, adminBearer: bearer, reportBearer, databasePath: ":memory:",
    allowedPaths: ["/", "/news"], allowedEvents: ["page_view", "conversion"], allowedCampaigns: ["spring"], now: () => now });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const record = async (event, path, campaign) => {
    const response = await fetch(base + "/v1/events", { method: "POST",
      headers: { Origin: site, "Content-Type": "application/json" }, body: JSON.stringify({ event, path, campaign }) });
    assert.equal(response.status, 204);
  };
  await record("page_view", "/", "spring");
  now += 2 * 3_600_000;
  await record("page_view", "/news", "unknown");
  await record("conversion", "/news", "spring");
  const endpoint = base + "/v1/report/breakdown";
  const from = "2026-02-27";
  const to = "2026-02-28";
  const available_from = "2026-01-30";
  const headers = { Authorization: `Bearer ${reportBearer}` };
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: { ...headers, Origin: site } })).status, 401);
  for (const invalid of ["from=2026-02-30", "from=2025-01-01", "to=2026-03-01", "group=count", "limit=0", "event=a&event=b", "unknown=x"]) {
    const response = await fetch(endpoint + "?" + invalid, { headers });
    assert.equal(response.status, 400, invalid);
    await response.body.cancel();
  }
  assert.equal((await fetch(endpoint + "?campaign=unknown", { headers })).status, 422);
  assert.equal((await fetch(endpoint + "?path=%2Funknown", { headers })).status, 422);
  assert.equal((await fetch(endpoint + "?event=unknown", { headers })).status, 422);
  const params = `?from=${from}&to=${to}&group=campaign&event=page_view&limit=1`;
  const first = { from, to, group: "campaign", total: 2, available_from, filters: { event: "page_view" }, rows: [{ value: "", count: 1 }], next_offset: 1 };
  assert.deepEqual(await fetch(endpoint + params, { headers }).then(response => response.json()), first);
  assert.deepEqual(await fetch(endpoint + params + "&offset=1", { headers }).then(response => response.json()),
    { from, to, group: "campaign", total: 2, available_from, filters: { event: "page_view" }, rows: [{ value: "spring", count: 1 }] });
  assert.deepEqual(await fetch(endpoint + `?from=${from}&to=${to}`, { headers }).then(response => response.json()),
    { from, to, group: "day", total: 3, available_from, filters: {}, rows: [{ value: to, count: 2 }, { value: from, count: 1 }] });
  assert.deepEqual(await fetch(endpoint + `?from=${from}&to=${to}&campaign=spring&path=%2Fnews&group=event`, { headers }).then(response => response.json()),
    { from, to, group: "event", total: 1, available_from, filters: { campaign: "spring", path: "/news" }, rows: [{ value: "conversion", count: 1 }] });
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const { stdout } = await exec(process.execPath, [cli, "breakdown", base, "--from", from, "--to", to,
    "--group", "campaign", "--event", "page_view", "--limit", "1"], { env: { ...process.env, ANALYTICS_REPORT_BEARER: reportBearer } });
  assert.deepEqual(JSON.parse(stdout), first);
});

test("client declines malformed URLs, unsupplied event names and ambiguous campaign attribution", async () => {
  const bodies = [];
  const options = { consent: true, page: site + "/?utm_campaign=spring&utm_campaign=summer", policy: {},
    campaigns: ["spring", "summer"], events: ["page_view"],
    fetcher: async (url, request) => { bodies.push(JSON.parse(request.body)); return { ok: true }; } };
  assert.equal(await track("page_view", { ...options, page: "broken URL" }), false);
  assert.equal(await track("page_view", { ...options, endpoint: "http://[malformed" }), false);
  assert.equal(await track("unreviewed", options), false);
  assert.equal(await track("page_view", options), true);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].campaign, "");
});

test("protected reports filter allowlisted referrers and fill zero days only within retention", async t => {
  const server = analyticsServer({ siteOrigin: site, adminBearer: bearer, databasePath: ":memory:", retentionDays: 3,
    allowedReferrers: ["fixture.test"], now: () => Date.parse("2026-02-27T12:00:00Z") });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  for (const referrer of ["fixture.test", "other.test"]) {
    assert.equal((await fetch(base + "/v1/events", { method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
      body: JSON.stringify({ event: "page_view", path: "/", referrer }) })).status, 204);
  }
  const report = params => fetch(base + "/v1/report/breakdown?" + params, { headers: { authorization: "Bearer " + bearer } });
  const first = await (await report("referrer=fixture.test&from=2026-02-24&fill_days=true&limit=2")).json();
  assert.equal(first.total, 1);
  assert.deepEqual(first.filters, { referrer: "fixture.test" });
  assert.deepEqual(first.rows, [{ value: "2026-02-27", count: 1 }, { value: "2026-02-26", count: 0 }]);
  assert.equal(first.next_offset, 2);
  assert.deepEqual((await (await report("from=2026-02-24&fill_days=true&limit=2&offset=2")).json()).rows,
    [{ value: "2026-02-25", count: 0 }]);
  assert.equal((await report("referrer=unconfigured.test")).status, 422);
  assert.equal((await report("group=path&fill_days=true")).status, 400);
});


test("new daily dimensions stop at the persisted cap while an existing dimension can increment", async t => {
  const scratch = await mkdtemp(join(tmpdir(), "cms-analytics-capacity-"));
  const databasePath = join(scratch, "counts.sqlite");
  const now = Date.parse("2026-01-12T12:00:00Z");
  const server = analyticsServer({ siteOrigin: site, adminBearer: bearer, databasePath, now: () => now,
    allowedPaths: ["/existing", "/new"] });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(scratch, { recursive: true, force: true });
  });
  const db = new DatabaseSync(databasePath);
  const day = Math.floor(now / 86_400_000);
  const insert = db.prepare("INSERT INTO daily VALUES (?, 'page_view', ?, '', '', 1)");
  db.exec("BEGIN");
  insert.run(day, "/existing");
  for (let index = 0; index < 999; index++) insert.run(day, `/fixture-${index}`);
  db.exec("COMMIT");
  db.close();
  const url = `http://127.0.0.1:${server.address().port}/v1/events`;
  const record = async path => fetch(url, { method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
    body: JSON.stringify({ event: "page_view", path }) });
  const rejected = await record("/new");
  assert.equal(rejected.status, 429);
  await rejected.json();
  assert.equal((await record("/existing")).status, 204);
});

test("reports can reconcile retained dimensions after collection configuration changes", async t => {
  const folder = await mkdtemp(join(tmpdir(), "cms-analytics-retired-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const config = { siteOrigin: site, adminBearer: bearer, databasePath: join(folder, "history.sqlite"),
    now: () => Date.parse("2026-12-09T12:00:00Z") };
  async function bind(options) {
    const app = analyticsServer({ ...config, ...options });
    await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
    return { app, url: "http://127.0.0.1:" + app.address().port };
  }
  const original = await bind({ allowedPaths: ["/retired"], allowedCampaigns: ["former"] });
  try {
    const recorded = await fetch(original.url + "/v1/events", { method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
      body: JSON.stringify({ event: "page_view", path: "/retired", campaign: "former" }) });
    assert.equal(recorded.status, 204);
  } finally { await new Promise(resolve => original.app.close(resolve)); }
  const updated = await bind({ allowedPaths: ["/current"], allowedCampaigns: ["current"] });
  t.after(() => new Promise(resolve => updated.app.close(resolve)));
  const headers = { Authorization: "Bearer " + bearer };
  const path = updated.url + "/v1/report/breakdown?campaign=former&path=%2Fretired";
  const good = await fetch(path, { headers });
  assert.equal(good.status, 200);
  assert.equal((await good.json()).total, 1);
  const outside = await fetch(path + "&from=2026-12-08&to=2026-12-08", { headers });
  assert.equal(outside.status, 422);
  await outside.json();
});
