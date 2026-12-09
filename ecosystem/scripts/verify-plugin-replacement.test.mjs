import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixtureCms, listen, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

test("plugin replacement verifies a candidate before atomically migrating settings and archive", { timeout: 30_000 }, async t => {
  const key = "fixture_replacement";
  const { base, env, request, scratch } = await fixtureCms(t, {
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true", CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
  });
  const folder = join(scratch, "plugin");
  await exec(process.execPath, ["ecosystem/scripts/new-extension.mjs", "agent-plugin", key, folder], { cwd: repository });
  const manifestFile = join(folder, "kujo-plugin.json");
  const packageFile = join(folder, "package.json");
  const manifest = JSON.parse(await readFile(manifestFile));
  const packageInfo = JSON.parse(await readFile(packageFile));
  async function pack(version, settingName) {
    manifest.version = packageInfo.version = version;
    manifest.settings_schema = {
      type: "object",
      properties: { service_url: { type: "string" }, [settingName]: { type: "string", minLength: 1 } },
      additionalProperties: false, required: ["service_url", settingName],
    };
    await writeFile(manifestFile, JSON.stringify(manifest));
    await writeFile(packageFile, JSON.stringify(packageInfo));
    await exec("python3", ["package.py"], { cwd: folder });
    const release = JSON.parse(await readFile(join(folder, "dist", "release.json")));
    const archivePath = join(folder, "dist", release.artifact);
    const archive = await readFile(archivePath);
    return { sha256: release.sha256, path: archivePath, data_base64: archive.toString("base64") };
  }
  const oldArchive = await pack("0.1.0", "headline");
  const newArchive = await pack("0.2.0", "title");
  let candidateDigest = newArchive.sha256;
  let ready = false;
  let duringProbe;
  let probes = 0;
  const runtime = archive => createServer((incoming, response) => {
    if (incoming.url !== "/health") {
      response.writeHead(404).end();
      return;
    }
    assert.equal(incoming.headers.authorization, undefined);
    if (archive === newArchive) {
      probes += 1;
      duringProbe?.();
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      ready: archive === oldArchive || ready,
      plugin_key: key,
      archive_sha256: archive === oldArchive ? oldArchive.sha256 : candidateDigest,
    }));
  });
  const oldUrl = await listen(t, runtime(oldArchive));
  const newUrl = await listen(t, runtime(newArchive));
  async function deploy(archive, expectedStatus, replacement, installOnly = false) {
    const payload = { install_only: installOnly, expected_kind: "plugin", expected_sha256: archive.sha256, data_base64: archive.data_base64 };
    if (replacement) payload.replacement = replacement;
    const response = await fetch(base + "/v1/extensions/packages/upload", {
      method: "POST", headers: { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(data));
    return data.data;
  }

  const initial = await deploy(oldArchive, 200, undefined, true);
  await deploy(newArchive, 409, undefined, true);
  const id = initial.extension.id;
  const settingsRoute = "/v1/extensions/settings/plugin/" + id;
  const plugin = async () => (await request("/v1/plugins")).items.find(row => row.id === id);
  const activeConfig = { ...JSON.parse((await plugin()).config_json), settings: { service_url: oldUrl, headline: "Existing headline" } };
  await patch(base, env, "/v1/plugins/" + id, { status: "active", config: activeConfig });
  const baseline = await request(settingsRoute);
  const replacement = { expected_id: id, expected_revision: baseline.revision,
    expected_status: "active", expected_current_sha256: oldArchive.sha256 };

  const translatedSettings = { service_url: newUrl, title: "Existing headline" };
  const candidate = { ...replacement, settings: translatedSettings };

  // A migration is required before the new schema accepts these settings.
  await deploy(newArchive, 422, replacement);
  assert.equal(probes, 0);
  await deploy(newArchive, 404, { ...candidate, expected_id: id + 1 });
  await deploy(newArchive, 409, { ...candidate, expected_status: "inactive" });
  await deploy(newArchive, 409, { ...candidate, expected_current_sha256: newArchive.sha256 });
  await deploy(newArchive, 422, { ...candidate, settings: { ...translatedSettings, service_url: newUrl + "?token=no" } });
  assert.equal(probes, 0);
  await deploy(newArchive, 502, candidate);
  ready = true;
  candidateDigest = oldArchive.sha256;
  await deploy(newArchive, 502, candidate);
  assert.deepEqual(await request(settingsRoute), baseline);
  assert.equal((await readdir(join(scratch, "extensions"))).length, 2);

  candidateDigest = newArchive.sha256;
  duringProbe = () => {
    // Simulate a separate writer after preflight begins.
    execFileSync("python3", ["-c",
      "import sqlite3, sys; db = sqlite3.connect(sys.argv[1]); db.execute('UPDATE plugins SET status = ? WHERE id = ?', ('inactive', sys.argv[2])); db.commit(); db.close()",
      join(scratch, "cms.db"), String(id)]);
  };
  await deploy(newArchive, 409, candidate);
  duringProbe = undefined;
  assert.equal((await plugin()).status, "inactive");
  await patch(base, env, "/v1/plugins/" + id, { status: "active" });

  const installed = await deploy(newArchive, 200, candidate);
  assert.equal(installed.package.sha256, newArchive.sha256);
  assert.equal(installed.previous_sha256, oldArchive.sha256);
  assert.equal(installed.runtime_verified, true);
  assert.equal(installed.extension.id, id);
  assert.equal(installed.extension.status, "active");
  await deploy(oldArchive, 409, { ...replacement, settings: activeConfig.settings });
  const newSettings = await request(settingsRoute);
  assert.deepEqual(newSettings.values, { title: translatedSettings.title });
  assert.deepEqual(JSON.parse((await plugin()).config_json).settings, translatedSettings);

  const rollbackOptions = join(scratch, "rollback.json");
  await writeFile(rollbackOptions, JSON.stringify({
    expected_id: id, expected_revision: newSettings.revision, expected_status: "active",
    expected_current_sha256: newArchive.sha256, settings: activeConfig.settings,
  }));
  const rollback = await exec("bash", ["scripts/cms-extensions.sh", "plugin:replace-zip", oldArchive.path, rollbackOptions], {
    cwd: repository, env: { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: oldArchive.sha256 },
  });
  const reverted = JSON.parse(rollback.stdout).data;
  assert.equal(reverted.package.sha256, oldArchive.sha256);
  assert.equal(reverted.previous_sha256, newArchive.sha256);
  assert.equal(reverted.extension.id, id);
  assert.equal(reverted.extension.status, "active");
  assert.deepEqual((await request(settingsRoute)).values, baseline.values);
  assert.equal((await readdir(join(scratch, "extensions"))).length, 2);
});
