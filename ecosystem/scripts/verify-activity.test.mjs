import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createActivityServer } from "../packages/activity-log/src/server.mjs";

test("P46 reads the same CMS audit history with protected table and export", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const service = await listen(t, createActivityServer({ cmsOrigin: base, dbFile: join(scratch, "cms.db") }));
  const installed = await install(env, "activity_log", "activity-log", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "activity_log");
  await patch(base, env, "/v1/plugins/" + installed.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username,
      status: "active", email: username + "@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const manager = await actor("audit-fixture-super", "super_admin");
  const unrelated = await actor("audit-fixture-other", "subscriber");
  const call = (path, token) => fetch(service + path, { headers: token ? { Authorization: "Bearer " + token } : {} });
  const path = "/activity?action=user.create";
  const anonymous = await call(path);
  assert.equal(anonymous.status, 401);
  await anonymous.body.cancel();
  const denied = await call(path, unrelated);
  assert.equal(denied.status, 403);
  await denied.body.cancel();
  const authorized = await call(path, manager);
  assert.equal(authorized.status, 200);
  const html = await authorized.text();
  assert.match(html, /user.create/u);
  assert.doesNotMatch(html, /@example\.test/u);
  const exported = await call("/v1/activity/export?action=user.create&limit=1", manager);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-disposition"), /attachment/u);
  const exportBody = await exported.json();
  assert.equal(exportBody.records[0].action, "user.create");
  assert.ok(exportBody.next_before);
});
