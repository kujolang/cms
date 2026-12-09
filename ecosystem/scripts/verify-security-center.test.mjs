import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createSecurityCenter } from "../packages/security-center/src/server.mjs";
import configuration from "../packages/security-center/examples/review.json" with { type: "json" };

test("P42 reports first-party read-only CMS checks to an authenticated reviewer", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const service = await listen(t, createSecurityCenter({ cmsOrigin: base, configuration }));
  const installed = await install(env, "security_center", "security-center", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "security_center");
  await patch(base, env, "/v1/plugins/" + installed.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username,
      status: "active", email: username + "@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const admin = await actor("security-auditor", "super_admin");
  const viewer = await actor("security-visitor", "subscriber");
  const call = session => fetch(service + "/v1/review", { headers: session ? { Authorization: "Bearer " + session } : {} });
  for (const [session, expected] of [[null, 401], [viewer, 403]]) {
    const denied = await call(session);
    assert.equal(denied.status, expected);
    await denied.body.cancel();
  }
  const result = await call(admin);
  assert.equal(result.status, 200);
  const report = await result.json();
  assert.equal(report.delivery.management_status, 401);
  assert.ok(report.alerts.some(item => item.code === "cleartext_origin"));
  assert.ok(report.roles.some(item => item.role_key === "super_admin" && item.broad_admin));
});
