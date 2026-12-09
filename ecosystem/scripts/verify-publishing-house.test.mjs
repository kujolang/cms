import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { cmsDraft } from "../packages/publishing-house/src/factory.mjs";
import { createPublishingHouseServer } from "../packages/publishing-house/src/server.mjs";

const factoryRoot = process.env.CMS_PUBLISHING_FACTORY_FIXTURE;
const run = "20261113-065550-16f495f8";
const factoryCommit = "639b6c31f5d3eb171246f324a82d96fbe5c960ff";
const sha256 = "c5859546f37719a02ac2c90d131fa3eaeabc465223d190f8523303a94c394250";
test("P49 verifies the retained published demo Factory run and imports a private CMS draft", {
  timeout: 45000, skip: !factoryRoot && "Set CMS_PUBLISHING_FACTORY_FIXTURE to the approved checkout with the complete public demo run",
}, async t => {
  const { base, env, request } = await fixtureCms(t);
  const service = await listen(t, createPublishingHouseServer({ cmsOrigin: base, factoryRoot, factoryCommit }));
  const installed = await install(env, "publishing_house", "publishing-house", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "publishing_house");
  await patch(base, env, "/v1/plugins/" + installed.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  const random = () => randomBytes(32).toString("hex");
  const owner = await request("/v1/users", { payload: {
    username: "factory-fixture-editor", display_name: "Factory Fixture Editor", role_key: "super_admin", status: "active",
    email: "factory-editor@example.test", password_hash: random(), password_salt: random(),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: owner.id } })).session.token;
  async function call(path, body, status) {
    const response = await fetch(service + path, { method: "POST", body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  await call("/v1/preview", { run, sha256: "0".repeat(64) }, 409);
  const preview = await call("/v1/preview", { run, sha256 }, 200);
  assert.equal(preview.provenance.package_sha256, sha256);
  assert.match(preview.body, /VideoOps/u);
  const path = "/v1/entries/by-slug/article/" + cmsDraft(preview).slug;
  const anonymous = await fetch(base + path);
  assert.equal(anonymous.status, 404);
  await anonymous.body.cancel();
  await call("/v1/draft", { run, sha256 }, 400);
  const body = { run, sha256, reviewed_draft: true };
  const created = await call("/v1/draft", body, 201);
  assert.equal((await call("/v1/draft", body, 200)).id, created.id);
  const found = await request(path);
  assert.equal(found.status, "draft");
  assert.deepEqual(JSON.parse(found.meta_json).publishing_house, preview.provenance);
  const delivery = await fetch(base + path);
  assert.equal(delivery.status, 404);
  await delivery.body.cancel();
});
