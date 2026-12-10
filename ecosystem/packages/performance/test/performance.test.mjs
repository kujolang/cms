import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { budgets, compareReports, measure } from "../src/measure.mjs";
import { createPerformanceServer } from "../src/server.mjs";
import demo from "../examples/budgets.json" with { type: "json" };

test("only configured paths are measured, broken budgets yield local advisory evidence", async () => {
  assert.throws(() => budgets({ ...demo, routes: [{ ...demo.routes[0], path: "//external.example" }] }), /Invalid performance route/u);
  assert.throws(() => budgets({ ...demo, routes: [{ ...demo.routes[0], path: "/assets/.." }] }), /Invalid performance route/u);
  let clock = 0;
  let requests = 0;
  const profile = budgets({ ...demo, routes: [{ path: "/assets/theme.css", ttfb_ms: 10, body_ms: 20, decoded_bytes: 50 }] });
  const output = await measure({ site: "https://site.example", profile, clock: () => clock += 15,
    request: async (path, options) => {
      assert.equal(path, "https://site.example/assets/theme.css");
      assert.equal(options.redirect, "manual");
      requests++;
      return new Response("x".repeat(12000), { headers: { "Content-Type": "text/css" } });
    },
  });
  assert.equal(requests, 3);
  assert.equal(output.passed, false);
  assert.deepEqual(output.routes[0].violations, ["ttfb_ms", "body_ms", "decoded_bytes"]);
  assert.equal(output.routes[0].recommendations.length, 2);
});

test("cache invalidation forwards only budget paths and a dedicated adapter credential", async t => {
  async function serve(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    return "http://127.0.0.1:" + server.address().port;
  }
  const manager = "cms_session_" + "a".repeat(64);
  const reader = "cms_session_" + "b".repeat(64);
  const cacheToken = "c".repeat(32);
  const cms = await serve(createServer((req, res) => {
    const operation = req.url === "/v1/auth/me";
    const data = operation ? { authenticated: true, user: { status: "active",
      permissions: [req.headers["x-cms-session"] === manager ? "performance.manage" : "performance.read"] } } :
      { plugins: [{ manifest: { key: "performance" }, status: "active" }] };
    res.end(JSON.stringify({ ok: true, data }));
  }));
  const stored = new Set([...demo.routes.map(route => route.path), "/unrelated"]);
  let attempts = 0;
  const cache = await serve(createServer(async (req, res) => {
    attempts++;
    assert.equal(req.url, "/v1/cache/purge");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, "Bearer " + cacheToken);
    assert.equal(req.headers["x-cms-session"], undefined);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { paths } = JSON.parse(Buffer.concat(chunks));
    assert.deepEqual(paths, demo.routes.map(route => route.path));
    for (const path of paths) stored.delete(path);
    res.writeHead(204).end();
  }));
  const perf = await serve(createPerformanceServer({ cmsOrigin: cms, publicOrigin: cache,
    profile: demo, cacheOrigin: cache, cacheToken }));
  const purge = (session, body) => fetch(perf + "/v1/cache/purge", {
    method: "POST", headers: { authorization: "Bearer " + session }, body,
  });
  assert.equal((await purge(reader)).status, 403);
  assert.equal((await purge(manager, "{}")).status, 400);
  assert.equal(attempts, 0);
  const response = await purge(manager);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).invalidated_paths, demo.routes.map(route => route.path));
  assert.deepEqual([...stored], ["/unrelated"]);
  assert.equal((await purge(manager)).status, 200);
});

test("a failed route preserves measurements for the other configured routes", async () => {
  const profile = budgets(demo);
  const [, unavailable] = profile.routes;
  const report = await measure({ site: "https://site.example", profile, request: async url => {
    if (new URL(url).pathname === unavailable.path) throw new Error("transport failed");
    return new Response("small");
  } });
  assert.equal(report.passed, false);
  assert.equal(report.routes[0].status, 200);
  assert.deepEqual(report.routes[1].violations, ["transport_error"]);
  assert.equal(report.routes[1].measured, null);
});

test("report comparisons preserve units and leave unavailable measurements unquantified", () => {
  const route = (path, measured, violations = []) => ({path,measured,violations});
  const left = { sampled_at: "old", routes: [route("/", {ttfb_ms:10,body_ms:40,decoded_bytes:400}, ["ttfb_ms"]), route("/asset",null,["transport_error"])] };
  const right = { sampled_at: "new", routes: [route("/asset",{ttfb_ms:2, body_ms:4, decoded_bytes:40}), route("/", {ttfb_ms:5,body_ms:41,decoded_bytes:600}, ["decoded_bytes"])] };
  assert.equal(compareReports(null,right), null);
  assert.deepEqual(compareReports(left,right).routes, [
    {path:"/asset", delta:null, added_violations:[], cleared_violations:["transport_error"]},
    {path:"/", delta:{ttfb_ms:-5,body_ms:1,decoded_bytes:200}, added_violations:["decoded_bytes"],cleared_violations:["ttfb_ms"]},
  ]);
});
