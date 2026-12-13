import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "node:path";
import { promisify } from "node:util";
import { fixtureCms, install, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);
const missions = JSON.parse(await readFile(new URL("../mission.json", import.meta.url))).missions.filter(mission => mission.kind === "plugin");

test("every prerelease plugin has a bounded installed-state inspection report", { timeout: 120_000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  assert.equal(missions.length, 50);
  for (const { release } of missions) {
    const key = release.key;
    const source = new URL("../" + release.directory + "/../kujo-plugin.json", import.meta.url);
    const manifest = JSON.parse(await readFile(source));
    const result = await request("/v1/plugins/install", { payload: { manifest } });
    assert.equal(result.active, false, key);
    const state = await request("/v1/extensions/plugins/" + key);
    assert.equal(state.schema, "kujo.extensions.plugin-inspection/v1", key);
    assert.equal(state.key, key);
    assert.equal(state.status, "inactive", key);
    assert.equal(state.version, "1.0.0", key);
    assert.equal(state.runtime, manifest.runtime, key);
    assert.deepEqual(state.package, { method: "manifest", sha256: null }, key);
    assert.deepEqual(state.capabilities, manifest.capabilities ?? [], key);
    assert.deepEqual(state.declared_abilities.map(item => item.name), (manifest.abilities ?? []).map(item => item.name), key);
    assert.deepEqual(state.declared_connectors.map(item => item.key), (manifest.connectors ?? []).map(item => item.key), key);
    assert.equal(state.service_url_configured, false, key);
    assert.ok(state.issues.includes("inactive"), key);
    assert.equal(state.issues.includes("runtime_url_missing"), Object.hasOwn(manifest.settings_schema?.properties ?? {}, "service_url"), key);
    assert.match(state.links.settings, /^\/v1\/extensions\/settings\/plugin\/\d+$/u);
  }
  // Model persisted invalid data without making a second installation or patching each manifest.
  await exec("sqlite3", ["-cmd", ".timeout 5000", join(scratch, "cms.db"),
    "UPDATE plugins SET config_json = json_set(config_json, '$.settings', json('[]')) WHERE json_extract(config_json, '$.package_manifest.schema') = 'kujo.plugin/v1'"]);
  for (let offset = 0; offset < missions.length; offset += 5) {
    await Promise.all(missions.slice(offset, offset + 5).map(async ({ release: { key } }) => {
      const damaged = await request("/v1/extensions/plugins/" + key);
      assert.equal(damaged.config_schema_valid, false, key);
      assert.ok(damaged.issues.includes("invalid_settings"), key);
      assert.equal(damaged.service_url_configured, false, key);
      assert.ok(damaged.settings_fields.every(field => !Object.hasOwn(field, "value")), key);
    }));
  }
  assert.equal((await fetch(base + "/v1/extensions/plugins/page_builder")).status, 401);
  assert.equal((await fetch(base + "/v1/extensions/plugins/missing_plugin", {
    headers: { Authorization: "Bearer " + env.CMS_API_TOKEN },
  })).status, 404);
});

test("installed-state inspection redacts configuration values and reports managed package identity", { timeout: 60_000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const installed = await install(env, "page_builder", "page-builder", "plugin");
  const path = "/v1/extensions/plugins/page_builder";
  const id = installed.extension.id;
  const plugin = (await request("/v1/plugins")).items.find(item => item.id === id);
  const config = JSON.parse(plugin.config_json);
  config.settings = { service_url: "https://operator-only.example.invalid" };
  await patch(base, env, "/v1/plugins/" + id, { status: "active", config });
  const state = await request(path);
  assert.deepEqual(state.package, { method: "managed_zip", sha256: installed.package.sha256 });
  assert.equal(state.status, "active");
  assert.equal(state.service_url_configured, true);
  assert.equal(state.config_schema_valid, true);
  assert.deepEqual(state.issues, []);
  assert.deepEqual(state.settings_fields, []);
  assert.doesNotMatch(JSON.stringify(state), /operator-only|install_root|config_json/iu);
  const cli = await exec("bash", ["scripts/cms-extensions.sh", "plugin:inspect", "page_builder"], {
    cwd: repository, env: { ...process.env, ...env },
  });
  assert.deepEqual(JSON.parse(cli.stdout).data, state);
});

test("legacy plugin configuration diagnostics preserve unreadable data", { timeout: 45_000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const result = await request("/v1/plugins", { payload: {
    plugin_key: "legacy_fixture", name: "Legacy fixture", version: "1.0.0", config: "{incomplete",
  } });
  const id = result.id ?? result.plugin?.id;
  assert.ok(id);
  const state = await request("/v1/extensions/plugins/legacy_fixture");
  assert.equal(state.config_schema_valid, false);
  assert.ok(state.issues.includes("invalid_settings"));
  const path = base + "/v1/extensions/settings/plugin/" + id;
  const headers = { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" };
  assert.equal((await fetch(path, { headers })).status, 409);
  assert.equal((await fetch(path, { method: "PATCH", headers,
    body: JSON.stringify({ expected_revision: "legacy", settings: { title: "Unsafe overwrite" } }),
  })).status, 409);
  const resultRow = await exec("sqlite3", [join(scratch, "cms.db"),
    "SELECT config_json FROM plugins WHERE plugin_key = 'legacy_fixture'"]);
  assert.equal(resultRow.stdout.trimEnd(), "{incomplete");
});
