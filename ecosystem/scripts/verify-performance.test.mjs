import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createPerformanceServer } from "../packages/performance/src/server.mjs";
import budgets from "../packages/performance/examples/budgets.json" with { type: "json" };

test("P43 measures public delivery, reports cache visibility and protects report invalidation", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  let requests = 0;
  const site = await listen(t, createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.ok(["/", "/assets/theme.css"].includes(req.url));
    requests++;
    res.writeHead(200, { ETag: '"fixture"', "Cache-Control": "public, max-age=60" }).end("fixture");
  }));
  const service = await listen(t, createPerformanceServer({ cmsOrigin: base, publicOrigin: site, profile: budgets }));
  const installed = await install(env, "performance", "performance", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "performance");
  await patch(base, env, "/v1/plugins/" + installed.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  const user = await request("/v1/users", { payload: {
    username: "performance-reviewer", display_name: "Fixture Reviewer", role_key: "super_admin",
    status: "active", email: "performance-reviewer@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  async function call(path, method, expected, auth = token) {
    const response = await fetch(service + path, { method, headers: auth ? { Authorization: "Bearer " + auth } : {} });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  }
  await call("/v1/probes", "POST", 401, null);
  await call("/v1/probes", "POST", 202);
  let result;
  for (let i = 0; i < 30; i++) {
    result = await call("/v1/report", "GET", 200);
    if (!result.checking) break;
    await delay(100);
  }
  assert.equal(result.report.routes[1].cache.revalidation, true);
  assert.equal(requests, 6);
  assert.equal((await call("/v1/report/invalidate", "POST", 200)).invalidated, true);
  assert.equal((await call("/v1/report", "GET", 200)).report, null);
});
