import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createContentModelsServer } from "../packages/content-models/src/server.mjs";

test("P04 previews and applies a portable model against a real CMS operator", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const editorOrigin = "http://127.0.0.1:" + socket.address().port;
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const editor = createContentModelsServer({ cmsOrigin: base, editorOrigin });
  await new Promise(resolve => editor.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => editor.close(resolve)));
  const plugin = await install(env, "content_models", "content-models", "plugin");
  const installed = (await request("/v1/plugins")).items.find(row => row.plugin_key === "content_models");
  await patch(base, env, "/v1/plugins/" + plugin.extension.id, {
    status: "active", config: { ...JSON.parse(installed.config_json), settings: { service_url: editorOrigin } },
  });
  const editorPage = await fetch(editorOrigin);
  assert.equal(editorPage.status, 200);
  assert.match(await editorPage.text(), /Preview changes/u);
  const user = await request("/v1/users", { payload: {
    username: "model-fixture", display_name: "Model Editor", role_key: "super_admin", status: "active",
    email: "models@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  async function call(path, body, expected = 200, session = token) {
    const response = await fetch(editorOrigin + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { ...(session && { Authorization: "Bearer " + session }), ...(body && { "Content-Type": "application/json", Origin: editorOrigin }) },
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  await call("/v1/models", undefined, 401, null);
  const model = { schema: "kujo.cms.content-model/v1", type_key: "portrait", label: "Portraits", singular_label: "Portrait",
    description: "Fictional contributors.", taxonomies: [], fields: { display: { type: "text", required: true } } };
  const preview = await call("/v1/models/preview", model);
  assert.deepEqual(preview.conflicts, []);
  assert.ok(!(await request("/v1/content-types")).items.some(row => row.type_key === "portrait"));
  assert.equal((await call("/v1/models/apply", { model, token: preview.token })).mode, "create");
  await request("/v1/entries", { payload: { content_type_key: "portrait", slug: "fixture-portrait", title: "Portrait", status: "draft",
    meta: { custom_fields: { display: "Text" } },
  } });
  const invalid = { ...model, fields: { display: { type: "boolean" } } };
  const migration = await call("/v1/models/preview", invalid);
  assert.equal(migration.checked, 1);
  assert.equal(migration.conflicts.length, 1);
  await call("/v1/models/apply", { model: invalid, token: migration.token }, 409);
  assert.deepEqual((await call("/v1/models")).models.find(item => item.type_key === "portrait"), model);
});
