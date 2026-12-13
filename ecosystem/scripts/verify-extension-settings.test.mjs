import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fixtureCms, install, patch } from "../blueprints/fixture.mjs";

test("extension settings project only supported scalars and merge with an exact revision", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const installed = await install(env, "estate", "estate-theme", "theme");
  const id = installed.extension.id;
  const theme = (await request("/v1/themes")).items.find(item => item.id === id);
  const config = JSON.parse(theme.config_json);
  const schema = config.package_manifest.settings_schema;
  Object.assign(schema.properties, {
    mode: { type: "string", title: "Mode", enum: ["normal", "compact"] },
    preview_url: { type: "string", format: "uri" },
    admin_token: { type: "string" },
    nested: { type: "object" },
    preset: { type: "string", default: "operator-only" },
  });
  config.settings = {
    site_title: "Original title", page_size: 8, mode: "normal",
    preview_url: "https://preview.example.test/", admin_token: "synthetic-private-value",
    nested: { flag: true }, preset: "reserved",
  };
  await patch(base, env, "/v1/themes/" + id, { config });
  const path = "/v1/extensions/settings/theme/" + id;
  assert.equal((await fetch(base + path)).status, 401);
  const initial = await request(path);
  assert.deepEqual(Object.keys(initial.values).sort(), ["mode", "page_size", "site_title"]);
  assert.equal(initial.fields.find(field => field.key === "page_size").max, 36);
  assert.deepEqual(initial.fields.find(field => field.key === "mode").choices, ["normal", "compact"]);

  function update(settings, expected_revision = initial.revision) {
    return fetch(base + path, { method: "PATCH", headers: {
      Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json",
    }, body: JSON.stringify({ expected_revision, settings }) });
  }
  for (const invalid of [{ preview_url: "https://invalid.example.test/" }, { admin_token: "redacted" },
    { preset: "read-only" }, { page_size: 999 }, { mode: "foreign" }, { site_title: false }]) {
    assert.equal((await update(invalid)).status, 400);
  }
  const [first, second] = await Promise.all([update({ site_title: "First writer" }), update({ site_title: "Second writer" })]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const accepted = await (first.ok ? first : second).json();
  assert.notEqual(accepted.data.revision, initial.revision);
  assert.equal((await update({ page_size: 9 })).status, 409);
  const live = (await request("/v1/themes")).items.find(item => item.id === id);
  const current = JSON.parse(live.config_json);
  assert.deepEqual(current.storage, config.storage);
  assert.deepEqual(current.package, config.package);
  assert.deepEqual(current.settings.nested, config.settings.nested);
  assert.equal(current.settings.admin_token, config.settings.admin_token);
  assert.equal(current.settings.site_title, accepted.data.values.site_title);
  current.settings.padding = "a".repeat(65520 - JSON.stringify(current.settings).length);
  await patch(base, env, "/v1/themes/" + id, { config: current });
  const padded = await request(path);
  assert.equal((await update({ site_title: "x".repeat(120) }, padded.revision)).status, 400);
  assert.equal((await request(path)).revision, padded.revision);
  const listResponse = await fetch(base + "/v1/themes");
  assert.equal(listResponse.status, 200, listResponse.ok ? undefined : "Theme list: " + await listResponse.text());
  const list = await listResponse.json();
  const delivery = JSON.parse(list.data.items.find(item => item.id === id).config_json);
  assert.equal(delivery.settings.site_title, accepted.data.values.site_title);
  assert.equal(delivery.settings.admin_token, undefined);
  assert.equal(delivery.storage, undefined);
  async function token(role_key, permissions) {
    await request("/v1/auth/roles", { payload: { role_key, name: role_key, permissions } });
    const secret = () => randomBytes(32).toString("hex");
    const actor = await request("/v1/users", { payload: { role_key, username: role_key, display_name: role_key,
      email: role_key + "@example.test", status: "active", password_hash: secret(), password_salt: secret() } });
    return (await request("/v1/auth/sessions", { payload: { user_id: actor.id } })).session.token;
  }
  function activate(credential) {
    return fetch(base + "/v1/themes/" + id + "/activate", { method: "POST", headers: { "X-CMS-Session": credential } });
  }
  assert.equal((await activate(await token("settings_writer", ["cms.read", "cms.write"]))).status, 403);
  assert.equal((await activate(await token("settings_manager", ["cms.read", "admin.settings"]))).status, 200);
  const activeResponse = await fetch(base + "/v1/themes/active");
  assert.equal(activeResponse.status, 200, activeResponse.ok ? undefined : "Active theme: " + await activeResponse.text());
  const publicActive = await activeResponse.json();
  assert.equal(JSON.parse(publicActive.data.config_json).settings.admin_token, undefined);
});


test("typed settings retain whole-configuration constraints", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const result = await request("/v1/plugins/install", { payload: {
    manifest: {
      schema: "kujo.plugin/v1", key: "style_limits", name: "Style limits", version: "1.0.0",
      license: "MIT", author: { name: "Fixture" }, runtime: "browser",
      settings_schema: { type: "object", additionalProperties: false,
        oneOf: [{ required: ["palette"] }, { required: ["spacing"] }],
        properties: { palette: { type: "string" }, spacing: { type: "string" } } },
      defaults: { palette: "paper" },
    },
  } });
  const path = "/v1/extensions/settings/plugin/" + result.plugin.id;
  const current = await request(path);
  const update = await fetch(base + path, {
    method: "PATCH",
    headers: { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ expected_revision: current.revision, settings: { spacing: "wide" } }),
  });
  assert.equal(update.status, 400);
  assert.match(await update.text(), /invalid_settings_combination/u);
  assert.deepEqual(await request(path), current);
});
