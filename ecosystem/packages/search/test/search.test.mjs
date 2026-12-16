import { openIndex, previewInput } from "../src/index.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { createSearchClient } from "../src/frontend.mjs";
import { createSearchServer } from "../src/server.mjs";

const publicOrigin = "https://search.example";
const row = (slug, overrides = {}) => ({
  id: "article:" + slug, entry_id: slug.length, slug, type: "article",
  url: publicOrigin + "/article/" + slug, title: "A field note", summary: "",
  description: "From the public journal", language: "en", searchable: true, taxonomies: {},
  ...overrides,
});

async function run(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return "http://127.0.0.1:" + server.address().port;
}

async function fixture(t, { batch = false, maxDocuments, requestsPerMinute = 100, weights, metricsPath = ":memory:" } = {}) {
  const index = [
    row("best", { title: "Café walking paths" }),
    row("good", { summary: "Café walking paths", language: "fr-CA", taxonomies: { category: ["Outdoor Trips"] } }),
    row("suppressed", { title: "Café walking paths", searchable: false }),
  ];
  const published = new Map(index.map((record) => [record.id, record]));
  let active = true;
  let failure = "";
  let indexGate;
  let indexReads = 0;
  let recordReads = 0;
  const cms = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, undefined);
    const url = new URL(request.url, "http://cms");
    const payload = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/v1/extensions/catalog") return payload(200, { data: { plugins: active ? [
      { status: "active", manifest: { key: "search", version: "1.0.0" } },
    ] : [] } });
    if (url.pathname === "/.well-known/kujo-site-index.json") {
      indexReads += 1;
      if (indexGate) await indexGate;
      if (failure === "index") return payload(500, { error: "Unavailable" });
      const offset = Number(url.searchParams.get("offset"));
      const finish = offset + Number(url.searchParams.get("limit"));
      const hasMore = finish < index.length;
      return payload(200, {
        schema: "kujo-cms-site-index/v1", record_batch_limit: batch ? 5 : undefined, items: index.slice(offset, finish),
        pagination: { offset, has_more: hasMore, next_offset: hasMore ? finish : null },
      });
    }
    if (url.pathname === "/v1/webmcp/record") {
      recordReads += 1;
      if (failure === "record") return payload(500, { error: "Unavailable" });
      if (url.searchParams.has("ids")) {
        const items = url.searchParams.get("ids").split(",").reverse().map(id => published.get(id)).filter(Boolean);
        return payload(200, {ok:true,data:{items}});
      }
      const current = published.get(url.searchParams.get("id"));
      return current ? payload(200, { ok: true, data: current }) : payload(404, { error: "Missing" });
    }
    return payload(404, {});
  });
  const cmsOrigin = await run(cms, t);
  const bearer = randomBytes(32).toString("hex");
  const service = createSearchServer({ cmsOrigin, siteOrigin: publicOrigin, adminBearer: bearer, maxDocuments,
    requestsPerMinute, weights, metricsPath });
  const serviceOrigin = await run(service, t);
  const operate = (path, method = "GET", headers = {}, body) => fetch(serviceOrigin + path, {
    method, headers: { authorization: "Bearer " + bearer, ...headers }, body,
  });
  assert.equal((await operate("/v1/index/refresh", "POST")).status, 200);
  return {
    origin: serviceOrigin, index, published, operate, query: createSearchClient(serviceOrigin),
    activate(on) { active = on; }, fail(operation) { failure = operation; },
    indexReads: () => indexReads, recordReads: () => recordReads,
    pauseIndex() {
      let release;
      indexGate = new Promise(resolve => { release = resolve; });
      return () => { indexGate = undefined; release(); };
    },
  };
}

test("indexes only public eligible records; ranks text and applies filters", async (t) => {
  const { query, origin } = await fixture(t);
  const result = await query("cafe walking");
  assert.deepEqual(result.results.map((item) => item.id), ["article:best", "article:good"]);
  assert.deepEqual(Object.keys(result.results[0]), ["id", "type", "url", "title", "description", "language"]);
  assert.equal(result.results[0].url, publicOrigin + "/article/best");
  const filtered = await query("café", { type: "article", lang: "fr-ca", taxonomy: "category", term: "OUTDOOR TRIPS" });
  assert.deepEqual(filtered.results.map((item) => item.id), ["article:good"]);
  assert.deepEqual((await query("missing", { type: "page" })).results, []);
  for (const query of ["?q=x&q=y", "?q=%00", "?q=x&limit=50", "?q=x&taxonomy=category", "?q=x&unknown=y"]) {
    assert.equal((await fetch(origin + "/v1/search" + query)).status, 400);
  }
  assert.deepEqual((await query('" cafe OR INSERT ')).results, []);
});

test("weight configuration and bounded candidate coverage affect results", async (t) => {
  const { query } = await fixture(t, { maxDocuments: 2, weights: [0.1, 1, 20, 1] });
  const result = await query("walking");
  assert.equal(result.results[0].id, "article:good");
  assert.equal(result.truncated, true);
});

test("private synthetic preview matches public rankings without recording visits or bypassing eligibility", async (t) => {
  const app = await fixture(t, { weights: [0.1, 1, 20, 1], requestsPerMinute: 1 });
  const route = "/v1/index/preview";
  const request = { synthetic: true, q: "cafe walking", expected_top_id: "article:good" };
  const headers = { "content-type": "application/json" };
  const preview = (payload, path = route) => app.operate(path, "POST", headers, JSON.stringify(payload));
  const metrics = async () => (await app.operate("/v1/metrics")).json();
  assert.equal((await fetch(app.origin + route, {
    method: "POST", headers, body: JSON.stringify(request),
  })).status, 401);
  assert.equal((await app.operate(route, "POST", { ...headers, origin: publicOrigin }, JSON.stringify(request))).status, 401);
  assert.equal((await preview(request, route + "?q=secret")).status, 400);
  assert.equal((await preview({ ...request, synthetic: false })).status, 400);
  assert.equal((await preview({ ...request, limit: 11 })).status, 400);
  assert.equal((await preview({ ...request, expected_top_id: "not-an-id" })).status, 400);
  assert.equal((await preview({ ...request, within: 2, limit: 1 })).status, 400);
  assert.equal((await preview({ ...request, q: "x".repeat(2100) })).status, 413);
  const response = await preview(request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(Object.keys(result), ["results", "truncated", "top_hit", "expectation_met"]);
  assert.equal(result.top_hit, "article:good");
  assert.equal(result.expectation_met, true);
  const topTwo = await preview({ ...request, expected_top_id: "article:best", within: 2 });
  assert.equal(topTwo.status, 200);
  const { expected_rank, expectation_met } = await topTwo.json();
  assert.equal(expected_rank, 2);
  assert.equal(expectation_met, true);
  assert.deepEqual(await metrics(), { days: [] });
  const publicResult = await app.query(request.q);
  assert.deepEqual(publicResult.results, result.results);
  const before = await metrics();
  const miss = await preview({ synthetic: true, q: "unknown", expected_top_id: null });
  assert.deepEqual(await miss.json(), { results: [], truncated: false, top_hit: null, expectation_met: true });
  const filtered = await preview({ ...request, lang: "en", expected_top_id: null });
  assert.equal((await filtered.json()).expectation_met, false);
  app.published.delete("article:good");
  const stale = await preview({ ...request, require_complete: true });
  const incomplete = await stale.json();
  assert.deepEqual(incomplete.results.map(item => item.id), ["article:best"]);
  assert.equal(incomplete.truncated, true);
  assert.equal(incomplete.checks.complete, false);
  assert.equal(incomplete.expectation_met, false);
  app.activate(false);
  assert.equal((await preview(request)).status, 404);
  assert.deepEqual(await metrics(), before);
});

test("preview admission is bounded separately from public search", async (t) => {
  const app = await fixture(t, { requestsPerMinute: 1 });
  const preview = () => app.operate("/v1/index/preview", "POST", { "content-type": "application/json" },
    JSON.stringify({ synthetic: true, q: "absent-fixture" }));
  for (let attempt = 0; attempt < 6; attempt += 1) assert.equal((await preview()).status, 200);
  assert.equal((await preview()).status, 429);
  assert.equal((await app.query("walking")).results.length, 2);
  const metrics = await (await app.operate("/v1/metrics")).json();
  assert.equal(metrics.days[0].queries, 1);
  assert.equal(metrics.days[0].empty, 0);
});

test("small pages check only requested candidates unless a stale hit needs a replacement", async t => {
  const { query, published, recordReads } = await fixture(t);
  assert.equal((await query("walking", { limit: 1 })).results[0].id, "article:best");
  assert.equal(recordReads(), 1);
  published.delete("article:best");
  assert.equal((await query("walking", { limit: 1 })).results[0].id, "article:good");
  assert.equal(recordReads(), 3);
});

test("CMS draft and exclusion changes suppress stale hits before rebuilding", async (t) => {
  const app = await fixture(t);
  app.published.delete("article:best");
  const exclusion = { ...app.published.get("article:good"), searchable: false };
  app.published.set(exclusion.id, exclusion);
  assert.deepEqual((await app.query("cafe")).results, []);

  const updated = row("good", { title: "Different text" });
  app.index[1] = updated;
  app.published.set(updated.id, updated);
  assert.deepEqual((await app.query("cafe")).results, []);
  assert.equal((await app.operate("/v1/index/refresh", "POST")).status, 200);
  assert.equal((await app.query("different")).results[0].id, updated.id);
});

test("operator guard, degraded refresh, fail-closed source, activation, and aggregate analytics", async (t) => {
  const app = await fixture(t);
  const initial = await app.query("walking");
  assert.equal(initial.results.length, 2);
  assert.equal((await app.query("unknown")).results.length, 0);
  assert.equal((await fetch(app.origin + "/v1/metrics")).status, 401);
  assert.equal((await app.operate("/v1/metrics", "GET", { origin: publicOrigin })).status, 401);
  const metrics = await (await app.operate("/v1/metrics")).json();
  assert.equal(metrics.days.length, 1);
  assert.equal(metrics.days[0].queries, 2);
  assert.equal(metrics.days[0].empty, 1);

  app.fail("index");
  assert.equal((await app.operate("/v1/index/refresh", "POST")).status, 503);
  assert.equal((await (await app.operate("/v1/index")).json()).degraded, true);
  assert.equal((await app.query("walking")).results.length, 2);
  app.fail("record");
  await assert.rejects(app.query("walking"), /503/u);
  app.activate(false);
  await assert.rejects(app.query("walking"), /404/u);
});

test("queued refresh acknowledges before source reads finish, coalesces and rechecks activation", async t => {
  const app = await fixture(t);
  const route = "/v1/index/refresh/queue";
  const status = async () => (await app.operate("/v1/index")).json();
  const settled = async () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const state = await status();
      if (!state.refresh_pending) return state;
      await setTimeout(10);
    }
    assert.fail("Queued refresh did not settle");
  };
  assert.equal((await fetch(app.origin + route, { method: "POST" })).status, 401);
  assert.equal((await app.operate(route, "POST", { origin: publicOrigin })).status, 401);
  const reads = app.indexReads();
  app.index.push(row("queued", { title: "A queued result" }));
  const release = app.pauseIndex();
  try {
    const accepted = await app.operate(route, "POST");
    assert.equal(accepted.status, 202);
    assert.deepEqual(await accepted.json(), { accepted: true, coalesced: false, status_path: "/v1/index" });
    assert.equal((await status()).refresh_pending, true);
    const duplicate = await app.operate(route, "POST");
    assert.equal(duplicate.status, 202);
    assert.equal((await duplicate.json()).coalesced, true);
  } finally { release(); }
  const refreshed = await settled();
  assert.equal(refreshed.indexed, 3);
  assert.equal(refreshed.degraded, false);
  assert.equal(app.indexReads(), reads + 1);

  app.activate(false);
  const inactive = await app.operate(route, "POST");
  assert.equal(inactive.status, 202);
  assert.equal((await inactive.json()).accepted, true);
  const skipped = await settled();
  assert.equal(skipped.degraded, true);
  assert.equal(skipped.last_refresh, refreshed.last_refresh);
  assert.equal(app.indexReads(), reads + 1);
});

test("rejects excess search requests without recording additional query metrics", async (t) => {
  const app = await fixture(t, { requestsPerMinute: 1 });
  await app.query("walking");
  await assert.rejects(app.query("walking"), /429/u);
  const successful = await (await app.operate("/v1/metrics")).json();
  assert.equal(successful.days[0].queries, 1);
});

test("synthetic relevance checks required and blocked hits, minimum and maximum results, and completeness", async t => {
  const { previewChecks } = await import("../src/index.mjs");
  const app = await fixture(t);
  const options = { synthetic: true, q: "walking", required_ids: ["article:good"], blocked_ids: ["article:best"],
    min_results: 2, max_results: 1, require_complete: true };
  const check = async body => app.operate("/v1/index/preview", "POST", { "content-type": "application/json" }, JSON.stringify(body));
  assert.equal((await check(options)).status, 400);
  const first = await (await check({ ...options, max_results: 2 })).json();
  assert.deepEqual(first.checks, { required_present: true, blocked_absent: false, minimum_met: true, maximum_met: true, complete: true });
  assert.equal(first.expectation_met, false);
  const limited = await (await check({ synthetic: true, q: "walking", limit: 1, max_results: 1, require_complete: true })).json();
  assert.equal(limited.results.length, 1);
  assert.equal(limited.truncated, true);
  assert.deepEqual(limited.checks, { maximum_met: false, complete: false });
  app.published.delete("article:best");
  const next = await (await check({ ...options, min_results: 1 })).json();
  assert.equal(next.expectation_met, false);
  assert.equal(next.checks.complete, false);
  app.index.splice(0, 1);
  assert.equal((await app.operate("/v1/index/refresh", "POST")).status, 200);
  const refreshed = await (await check({ ...options, min_results: 1 })).json();
  assert.equal(refreshed.expectation_met, true);
  assert.equal(refreshed.checks.complete, true);
  const result = { results: [{ id: "article:good" }], truncated: true };
  const limits = previewChecks(result, { required_ids: ["article:best"], min_results: 2, max_results: 0, require_complete: true });
  assert.deepEqual(limits, { required_present: false, minimum_met: false, maximum_met: false, complete: false });
});

test("optional metrics failures preserve eligible public results and flag an incomplete report", async t => {
  const scratch = await mkdtemp(join(tmpdir(), "cms-search-metrics-"));
  const metricsPath = join(scratch, "metrics.sqlite");
  const app = await fixture(t, { metricsPath });
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const db = new DatabaseSync(metricsPath);
  db.exec("CREATE TRIGGER refuse_write BEFORE INSERT ON query_days BEGIN SELECT RAISE(FAIL, 'fixture write failure'); END;");
  db.close();
  assert.ok((await app.query("cafe")).results.length > 0);
  assert.deepEqual(await (await app.operate("/v1/metrics")).json(), { days: [], incomplete: true });
});

test("FTS preserves meaningful marks in Hindi while retaining Latin accent tolerance", async t => {
  const { index, published, query, operate } = await fixture(t);
  const entries = [row("hindi-one", { title: "किरण café", entry_id: 55 }), row("hindi-two", { title: "कुरण cafè", entry_id: 56 })];
  for (const entry of entries) {
    index.push(entry);
    published.set(entry.id, entry);
  }
  assert.equal((await operate("/v1/index/refresh", "POST")).status, 200);
  assert.deepEqual((await query("किरण")).results.map(item => item.id), ["article:hindi-one"]);
  assert.deepEqual((await query("कुरण")).results.map(item => item.id), ["article:hindi-two"]);
  assert.ok((await query("cafe")).results.some(item => item.id === "article:hindi-one"));
});

test("search configuration and preview expectations reject missing array entries", () => {
  for (const weights of [Array(4), [1, 1, 1, NaN], "1111"]) {
    assert.throws(() => openIndex({ cmsOrigin: "https://cms.example", weights }), /four search weights/u);
  }
  for (const field of ["required_ids", "blocked_ids"]) {
    assert.throws(() => previewInput({ synthetic: true, q: "example", [field]: Array(1) }), /unique preview ID lists/u);
  }
});

test("batch eligibility preserves ranking and drops newly private records in one request", async t => {
  const {query, published, recordReads} = await fixture(t, {batch:true});
  assert.deepEqual((await query("walking")).results.map(row => row.id), ["article:best","article:good"]);
  assert.equal(recordReads(),1);
  published.delete("article:best");
  assert.deepEqual((await query("walking")).results.map(row => row.id), ["article:good"]);
  assert.equal(recordReads(),2);
});
