import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import sample from "../examples/spring.json" with { type: "json" };

const launch = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const definition = fileURLToPath(new URL("../examples/spring.json", import.meta.url));
const bearer = "local-reporting-fixture-not-a-credential-123";
const from = "2026-02-01", to = "2026-02-03";
const site = "https://campaign-fixture.example";

async function start(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(done => server.close(done)));
  return "http://127.0.0.1:" + server.address().port;
}

function run(origin, options = ["--from", from, "--to", to]) {
  return launch(process.execPath, [cli, "report-live", definition, ...options], {
    timeout: 5000,
    env: { ...process.env, CAMPAIGN_ANALYTICS_ORIGIN: origin, ANALYTICS_REPORT_BEARER: bearer },
  });
}

test("the live CLI requests only two scoped aggregates and discloses incomplete retention", async t => {
  const received = [];
  const origin = await start(t, createServer((request, reply) => {
    const url = new URL(request.url, site);
    const { event, path, campaign } = Object.fromEntries(url.searchParams);
    received.push({ path: url.pathname, method: request.method, query: Object.fromEntries(url.searchParams),
      authorization: request.headers.authorization, origin: request.headers.origin, connection: request.headers.connection });
    const rows = event === "page_view" ? [{ value: "2026-02-03", count: 3 }] : [{ value: "2026-02-02", count: 7 }];
    reply.writeHead(200, { "content-type": "application/json" });
    reply.end(JSON.stringify({ from, to, available_from: "2026-02-02", group: "day",
      filters: { campaign, event, ...(path && { path }) }, total: rows[0].count, rows }));
  }));
  const { stdout } = await run(origin);
  assert.deepEqual(JSON.parse(stdout), {
    campaign: sample.key, from, to, available_from: "2026-02-02", landings: 3, conversions: 7,
    truncated: true, days: [{ day: "2026-02-02", landings: 0, conversions: 7 }, { day: "2026-02-03", landings: 3, conversions: 0 }],
  });
  const required = { from, to, group: "day", limit: "90", campaign: sample.key };
  const request = query => ({ path: "/v1/report/breakdown", method: "GET", query, authorization: "Bearer " + bearer, origin: undefined, connection: "close" });
  assert.deepEqual(received.sort((a, b) => a.query.event.localeCompare(b.query.event)), [
    request({ ...required, event: "page_view", path: sample.landing }),
    request({ ...required, event: sample.conversion_event }),
  ]);
  const csv = await run(origin, ["--from", from, "--to", to, "--format", "csv"]);
  assert.deepEqual(csv.stdout.trim().split("\n"), [
    "kind,campaign,from,to,available_from,truncated,day,landings,conversions",
    "total,spring-open-house,2026-02-01,2026-02-03,2026-02-02,true,,3,7",
    "day,spring-open-house,2026-02-01,2026-02-03,2026-02-02,true,2026-02-02,0,7",
    "day,spring-open-house,2026-02-01,2026-02-03,2026-02-02,true,2026-02-03,3,0",
  ]);
});

test("the live CLI rejects unknown scope, inconsistent totals and ambiguous dates", async t => {
  let response;
  let received = 0;
  const origin = await start(t, createServer((request, reply) => {
    received++;
    const { event, campaign, path } = Object.fromEntries(new URL(request.url, site).searchParams);
    const canonical = {
      from, to, available_from: from, group: "day", filters: { campaign, event, ...(path && { path }) }, total: 0, rows: [],
    };
    reply.writeHead(200, { "content-type": "application/json" });
    reply.end(JSON.stringify({ ...canonical, ...response }));
  }));
  response = { filters: { campaign: "unrelated-campaign" } };
  await assert.rejects(run(origin), /scoped daily breakdown/);
  response = { next_offset: 90 };
  await assert.rejects(run(origin), /scoped daily breakdown/);
  response = { total: 2 };
  await assert.rejects(run(origin), /differ from the scoped total/);
  const before = received;
  await assert.rejects(run(origin, ["--from", "2026-02-30"]), /90 UTC days/);
  await assert.rejects(run(origin, ["--from", from, "--from", to]), /at most once/);
  assert.equal(received, before);
});

test("the CLI reads real Analytics allowlisted events and retains only its campaign", {
  skip: !process.env.CAMPAIGN_ANALYTICS_PACKAGE && "Set CAMPAIGN_ANALYTICS_PACKAGE to an extracted or reviewed Analytics package",
}, async t => {
  const { analyticsServer } = await import(pathToFileURL(resolve(process.env.CAMPAIGN_ANALYTICS_PACKAGE, "src/server.mjs")).href);
  const origin = await start(t, analyticsServer({
    siteOrigin: site, adminBearer: "different-fixture-admin-value-not-a-credential", reportBearer: bearer,
    databasePath: ":memory:", retentionDays: 2, now: () => Date.parse(to + "T12:00:00Z"),
    allowedPaths: [sample.landing, "/page/thanks"], allowedEvents: ["page_view", sample.conversion_event],
    allowedCampaigns: [sample.key, "other-campaign"],
  }));
  for (const [event, path, campaign] of [
    ["page_view", sample.landing, sample.key],
    ["page_view", "/page/thanks", sample.key],
    [sample.conversion_event, "/page/thanks", sample.key],
    [sample.conversion_event, sample.landing, "other-campaign"],
  ]) {
    const response = await fetch(origin + "/v1/events", {
      method: "POST", headers: { "content-type": "application/json", origin: site },
      body: JSON.stringify({ event, path, campaign }),
    });
    assert.equal(response.status, 204);
  }
  assert.deepEqual(JSON.parse((await run(origin)).stdout), {
    campaign: sample.key, from, to, available_from: "2026-02-02",
    landings: 1, conversions: 1, truncated: true, days: [{ day: to, landings: 1, conversions: 1 }],
  });
});

test("period comparison joins landed and converted changes and suppresses deltas for incomplete retention", async t => {
  const { compareCampaignReports } = await import("../src/analytics.mjs");
  let retained = "2026-01-01";
  let requests = 0;
  const origin = await start(t, createServer((request, reply) => {
    const { from, to, event, path, campaign } = Object.fromEntries(new URL(request.url, site).searchParams);
    requests++;
    const total = from === "2026-02-01" ? (path ? 9 : 4) : (path ? 3 : 6);
    reply.writeHead(200, { "content-type": "application/json" });
    reply.end(JSON.stringify({ from, to, available_from: retained, group: "day",
      filters: { event, campaign, ...(path && { path }) }, total, rows: [{ value: to, count: total }] }));
  }));
  const options = { origin, bearer, from, to, compareFrom: "2026-01-27", compareTo: "2026-01-29" };
  const compared = await compareCampaignReports(sample, options);
  assert.equal(compared.report.landings, 9);
  assert.equal(compared.comparison.conversions, 6);
  assert.deepEqual(compared.change, { landings: 6, conversions: -2 });
  assert.equal(compared.complete, true);
  retained = "2026-01-28";
  const partial = await compareCampaignReports(sample, options);
  assert.equal(partial.complete, false);
  assert.equal(partial.change, null);
  const before = requests;
  await assert.rejects(compareCampaignReports(sample, { ...options, compareTo: "2026-01-30" }), /equal/);
  await assert.rejects(compareCampaignReports(sample, { ...options, compareFrom: from, compareTo: to }), /nonoverlapping/);
  assert.equal(requests, before);
  const { stdout } = await launch(process.execPath, [cli, "compare-live", definition, "--from", from, "--to", to,
    "--compare-from", options.compareFrom, "--compare-to", options.compareTo], {
    env: { ...process.env, CAMPAIGN_ANALYTICS_ORIGIN: origin, ANALYTICS_REPORT_BEARER: bearer },
  });
  assert.deepEqual(JSON.parse(stdout), partial);
});
