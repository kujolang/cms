import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createSecurityCenter } from "../packages/security-center/src/server.mjs";
import { createActivityServer } from "../packages/activity-log/src/server.mjs";
import configuration from "../packages/security-center/examples/review.json" with { type: "json" };

test("P42 reports first-party read-only CMS checks to an authenticated reviewer", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const activityOrigin = await listen(t, createActivityServer({ cmsOrigin: base, dbFile: join(scratch, "cms.db") }));
  const activity = await install(env, "activity_log", "activity-log", "plugin");
  const activityRow = (await request("/v1/plugins")).items.find(item => item.plugin_key === "activity_log");
  await patch(base, env, "/v1/plugins/" + activity.extension.id, {
    status: "active", config: { ...JSON.parse(activityRow.config_json), settings: { service_url: activityOrigin } },
  });
  const service = await listen(t, createSecurityCenter({ cmsOrigin: base, activityOrigin, configuration }));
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
  for (const [role_key, permissions] of [
    ["security_reviewer", ["security.review"]],
    ["security_operator", ["security.alerts", "activity.read"]],
  ]) {
    await request("/v1/auth/roles", { payload: { role_key, name: role_key, permissions } });
  }
  const admin = await actor("security-auditor", "super_admin");
  const reviewer = await actor("restricted-reviewer", "security_reviewer");
  const operator = await actor("alert-operator", "security_operator");
  const viewer = await actor("security-visitor", "subscriber");
  const call = (session, operation = "review", extraHeaders = {}) => fetch(service + "/v1/" + operation,
    { headers: { ...(session ? { Authorization: "Bearer " + session } : {}), ...extraHeaders } });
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
  assert.equal(report.activity.status, "available");
  assert.ok(report.activity.records.some(row => row.action === "role.create" && row.status === 201 &&
    new Date(row.time).toISOString() === row.time));
  assert.ok(report.activity.records.some(row => row.action === "user.create"));
  for (const row of report.activity.records) assert.deepEqual(Object.keys(row).sort(), ["action", "status", "time"]);
  assert.doesNotMatch(JSON.stringify(report.activity), /restricted-reviewer|@example\.test|actor|target_id/u);

  const restricted = await call(reviewer);
  assert.equal(restricted.status, 200);
  assert.deepEqual((await restricted.json()).activity, {
    status: "denied", sampled: 0, more_available: false, records: [],
  });
  for (const [response, expected] of [
    [await call(reviewer, "alerts"), 403],
    [await call(operator, "review"), 403],
    [await call(operator, "alerts", { Origin: "https://untrusted.example" }), 401],
  ]) {
    assert.equal(response.status, expected);
    await response.body.cancel();
  }
  const notices = await call(operator, "alerts");
  assert.equal(notices.status, 200);
  const feed = await notices.json();
  assert.equal(feed.schema, "kujo.cms.security-alerts/v1");
  assert.equal(feed.activity_status, "available");
  assert.ok(feed.alerts.some(row => row.code === "role.create" && row.severity === "notice"));
  assert.ok(feed.alerts.some(row => row.code === "cleartext_origin"));
  assert.equal(Object.hasOwn(feed, "roles"), false);
  assert.doesNotMatch(JSON.stringify(feed), /restricted-reviewer|@example\.test|actor|target_id/u);

  await patch(base, env, "/v1/plugins/" + activity.extension.id, { status: "inactive" });
  const degraded = await call(operator, "alerts");
  assert.equal(degraded.status, 200);
  const unavailable = await degraded.json();
  assert.equal(unavailable.activity_status, "unavailable");
  assert.ok(unavailable.alerts.some(row => row.code === "security_activity_unavailable"));
  assert.ok(!unavailable.alerts.some(row => row.code === "role.create"));
  await patch(base, env, "/v1/plugins/" + installed.extension.id, { status: "inactive" });
  const inactive = await call(operator, "alerts");
  assert.equal(inactive.status, 404);
  await inactive.body.cancel();
});
