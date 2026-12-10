import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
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
  const { base, env, request, scratch } = await fixtureCms(t);
  const databasePath = join(scratch, "handoff.sqlite");
  const start = (state) => listen(t, createPublishingHouseServer({ cmsOrigin: base, factoryRoot, factoryCommit, databasePath: state }));
  const service = await start(databasePath);
  const installed = await install(env, "publishing_house", "publishing-house", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "publishing_house");
  await patch(base, env, "/v1/plugins/" + installed.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  const random = () => randomBytes(32).toString("hex");
  async function editor(name) {
    const owner = await request("/v1/users", { payload: {
      username: name, display_name: name, role_key: "super_admin", status: "active",
      email: name + "@example.test", password_hash: random(), password_salt: random(),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: owner.id } })).session.token;
  }
  const token = await editor("factory-fixture-editor");
  const second = await editor("factory-second-editor");
  async function call(path, body, status, baseUrl = service, actor = token) {
    const response = await fetch(baseUrl + path, { method: "POST", body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + actor, "Content-Type": "application/json" },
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
  const plan = await call("/v1/plan",{run,sha256},200);
  assert.equal(plan.disposition,"unlinked");
  await call("/v1/draft",{run,sha256,reviewed_draft:true,expected_draft_sha256:"0".repeat(64)},409);
  const body = { run, sha256, reviewed_draft: true, expected_draft_sha256:plan.expected_draft_sha256 };
  const created = await call("/v1/draft", body, 201);
  assert.equal((await call("/v1/draft", body, 200)).id, created.id);
  const found = await request(path);
  assert.equal(found.status, "draft");
  assert.deepEqual(JSON.parse(found.meta_json).publishing_house, preview.provenance);
  await patch(base, env, "/v1/entries/" + created.id + "/compose", {
    entry: { slug: "fixture-edited-factory-draft" }, revision_note: "Editorial slug change",
  });
  const restarted = await start(databasePath);
  assert.equal((await call("/v1/draft", body, 200, restarted, second)).id, created.id);
  const receiptPath = restarted + "/v1/handoffs/" + run;
  const privateReceipt = await fetch(receiptPath);
  assert.equal(privateReceipt.status,401);
  await privateReceipt.body.cancel();
  const receipt = await fetch(receiptPath,{headers:{Authorization:"Bearer " + second}});
  assert.equal(receipt.status,200);
  assert.deepEqual(await receipt.json(),{ run, sha256, entry_id:created.id, status:"draft", article_sha256:preview.provenance.article_sha256, factory_commit:factoryCommit });
  const legacy = await start(join(scratch, "first-use-upgrade.sqlite"));
  assert.equal((await call("/v1/draft", body, 200, legacy, second)).id, created.id);
  const retained = await request("/v1/entries/" + created.id);
  assert.equal(retained.slug, "fixture-edited-factory-draft");
  assert.deepEqual(JSON.parse(retained.meta_json).publishing_house, preview.provenance);
  assert.equal((await request("/v1/entries?content_type=article")).items.filter(item =>
    JSON.parse(item.meta_json).publishing_house?.run === run).length, 1);
  const delivery = await fetch(base + "/v1/entries/by-slug/article/fixture-edited-factory-draft");
  assert.equal(delivery.status, 404);
  await delivery.body.cancel();
});
