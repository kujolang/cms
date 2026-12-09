import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createContentImporter } from "../packages/content-importer/src/server.mjs";

test("P10 previews a portable file, safely creates real CMS drafts and replays its import receipt", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const service = await listen(t, createContentImporter({ cmsOrigin: base }));
  const upload = await install(env, "content_importer", "content-importer", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "content_importer");
  await patch(base, env, "/v1/plugins/" + upload.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  const actor = await request("/v1/users", { payload: { username: "fixture-importer", email: "fixture-importer@example.test", display_name: "Fixture Importer",
    role_key: "super_admin", status: "active", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: actor.id } })).session.token;
  const document = { schema: "kujo.cms.draft-import/v1", entries: [
    { type: "article", title: "Fixture article", slug: "fixture-import-article", excerpt: "", body: "Source content." },
  ] };
  async function call(route, body, status, auth = token) {
    const response = await fetch(service + route, { method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(auth && { Authorization: "Bearer " + auth }) },
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  await call("/v1/preview", document, 401, null);
  const plan = await call("/v1/preview", document, 200);
  assert.equal(plan.operations[0].operation, "create");
  const path = "/v1/entries/by-slug/article/fixture-import-article";
  assert.equal(await request(path, { missing: true }), null);
  await call("/v1/apply", { document, reviewed_plan: "0".repeat(64) }, 409);
  const input = { document, reviewed_plan: plan.plan };
  const receipt = await call("/v1/apply", input, 200);
  assert.equal(receipt.receipts[0].operation, "create");
  assert.equal((await call("/v1/apply", input, 200)).receipts[0].operation, "reused");
  const draft = await request(path);
  assert.equal(draft.status, "draft");
  const publicView = await fetch(base + path);
  assert.equal(publicView.status, 404);
  await publicView.body.cancel();
});
