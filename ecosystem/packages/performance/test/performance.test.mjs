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
  assert.deepEqual(output.routes[0].median,{ttfb_ms:15,body_ms:30});
  assert.deepEqual(output.routes[0].http_status_counts,{"200":3});
  assert.deepEqual(output.route_totals,{within_budget:0,violations:1,unavailable:0});
  assert.match(output.profile_sha256,/^[a-f0-9]{64}$/u);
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
  let probeRuns=0;
  const previousReport={passed:true,routes:[]};
  const perf = await serve(createPerformanceServer({ cmsOrigin: cms, publicOrigin: cache,
    profile: demo, cacheOrigin: cache, cacheToken,
    run:async()=>{
      if (probeRuns++) throw new Error("upstream measurement failed");
      return previousReport;
    } }));
  const postProbe=()=>fetch(perf+"/v1/probes",{method:"POST",headers:{authorization:"Bearer "+manager}});
  const getReport=()=>fetch(perf+"/v1/report",{headers:{authorization:"Bearer "+reader}}).then(response=>response.json());
  assert.equal((await postProbe()).status,202);
  assert.deepEqual((await getReport()).report,previousReport);
  assert.equal((await postProbe()).status,202);
  const afterFailure=await getReport();
  assert.deepEqual(afterFailure.report,previousReport);
  assert.match(afterFailure.last_probe_failure,/could not be measured/u);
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
  assert.equal(Object.hasOwn(await getReport(),"last_probe_failure"),false);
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

test("retains the count and HTTP history of samples taken before a route failed",async () => {
  const profile = budgets({...demo,routes:demo.routes.slice(0,1)});
  let attempts=0;
  const report = await measure({site:"https://site.example",profile,request:async()=>{
    if (attempts++) throw new Error("transport failed");
    return new Response("fixture",{status:503});
  }});
  assert.equal(report.routes[0].measured,null);
  assert.equal(report.routes[0].observed_samples,1);
  assert.deepEqual(report.routes[0].http_status_counts,{"503":1});
});

test("report comparisons preserve units and leave unavailable measurements unquantified", () => {
  const route = (path, measured, violations = []) => ({path,measured,violations});
  const left = { sampled_at: "old", routes: [route("/", {ttfb_ms:10,body_ms:40,decoded_bytes:400}, ["ttfb_ms"]), route("/asset",null,["transport_error"])] };
  const right = { sampled_at: "new", routes: [route("/asset",{ttfb_ms:2, body_ms:4, decoded_bytes:40}), route("/", {ttfb_ms:5,body_ms:41,decoded_bytes:600}, ["decoded_bytes"])] };
  assert.equal(compareReports(null,right), null);
  assert.equal(compareReports({...left,profile_sha256:"old"},{...right,profile_sha256:"new"}),null);
  assert.deepEqual(compareReports(left,right).routes, [
    {path:"/asset", delta:null, added_violations:[], cleared_violations:["transport_error"]},
    {path:"/", delta:{ttfb_ms:-5,body_ms:1,decoded_bytes:200}, added_violations:["decoded_bytes"],cleared_violations:["ttfb_ms"]},
  ]);
});

test("a failed stream cancellation preserves a measured size violation and releases the reader", async () => {
  const profile = { samples: 2, routes: [{ path: "/", ttfb_ms: 1000, body_ms: 1000, decoded_bytes: 1024 }] };
  const bodies = [];
  const result = await measure({ site: "https://site.example", profile, request: async () => {
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); },
      cancel() { throw new Error("The response closed during cancellation."); },
    });
    bodies.push(body);
    return new Response(body);
  } });
  assert.deepEqual(result.routes[0].violations, ["decoded_bytes", "sampling_size_limit"]);
  assert.equal(result.routes[0].observed_samples, 2);
  assert.ok(bodies.every(body => !body.locked));
});

test("a slow response cancellation cannot delay or erase the hard byte-cap measurement", { timeout: 1500 }, async () => {
  const profile = { samples: 2, routes: [{ path: "/", ttfb_ms: 1000, body_ms: 1000, decoded_bytes: 1024 }] };
  const chunk = new Uint8Array(8 * 1024 * 1024 + 1);
  const cleanup = Promise.withResolvers();
  const bodies = [];
  let canceled = 0;
  try {
    const report = await measure({ site: "https://site.example", profile, request: async () => {
      const body = new ReadableStream({
        start(controller) { controller.enqueue(chunk); },
        cancel() { canceled += 1; return cleanup.promise; },
      });
      bodies.push(body);
      return new Response(body);
    } });
    assert.equal(canceled, 2);
    assert.deepEqual(report.routes[0].violations, ["decoded_bytes", "sampling_size_limit"]);
    assert.equal(report.routes[0].observed_samples, 2);
    assert.ok(bodies.every(body => !body.locked));
  } finally {
    cleanup.resolve();
  }
});
