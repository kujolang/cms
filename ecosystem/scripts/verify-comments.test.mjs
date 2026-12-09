import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createCommentsServer } from "../packages/comments/src/server.mjs";

test("P38 checks published CMS identity and moderates private threaded comments", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const service = await listen(t, createCommentsServer({ cmsOrigin: base, databasePath: join(scratch, "comments.sqlite") }));
  const plugin = await install(env, "comments", "comments", "plugin");
  const path = "/v1/comments/article/welcome";
  const call = async (route, { token, body, expected = 200 } = {}) => {
    const response = await fetch(service + route, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { ...(token && { Authorization: "Bearer " + token }), ...(body && { "Content-Type": "application/json" }) },
    });
    assert.equal(response.status, expected, await response.clone().text());
    return response;
  };
  await (await call(path, { expected: 404 })).body.cancel();
  const installed = (await request("/v1/plugins")).items.find(row => row.plugin_key === "comments");
  await patch(base, env, "/v1/plugins/" + plugin.extension.id, {
    status: "active", config: { ...JSON.parse(installed.config_json), settings: { service_url: service } },
  });
  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, display_name: username, role_key,
      status: "active", email: username + "@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const user = await actor("fixture-reader", "subscriber");
  const moderator = await actor("fixture-moderator", "super_admin");
  const body = { request_id: randomUUID(), body: "Comments after a live install." };
  const submitted = await (await call(path, { token: user, body, expected: 202 })).json();
  assert.deepEqual((await (await call(path)).json()).comments, []);
  await (await call("/v1/moderation", { token: user, expected: 403 })).body.cancel();
  const queue = await (await call("/v1/moderation", { token: moderator })).json();
  assert.equal(queue.comments[0].id, submitted.id);
  await (await call("/v1/moderation/" + submitted.id, {
    token: moderator, body: { state: "approved", version: 1 },
  })).body.cancel();
  const rendered = await (await call(path + "/html")).text();
  assert.match(rendered, /Comments after a live install\./u);
  assert.doesNotMatch(rendered, /@example\.test/u);
  await patch(base, env, "/v1/plugins/" + plugin.extension.id, { status: "inactive" });
  await (await call(path, { expected: 404 })).body.cancel();
});
