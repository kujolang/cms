import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixtureCms, patch, repository } from "../blueprints/fixture.mjs";

const run = promisify(execFile);

test("F07 starter builds are validated and installed through native CMS intake", { timeout: 45_000 }, async t => {
  const { request, env, scratch, base } = await fixtureCms(t);
  for (const kind of ["theme", "plugin"]) {
    const destination = join(scratch, kind);
    const key = "fixture_" + kind;
    const args = ["ecosystem/scripts/new-extension.mjs", kind, key, destination, "Fixture " + kind];
    await run(process.execPath, args, { cwd: repository });
    await assert.rejects(run(process.execPath, args, { cwd: repository }));
    const manifest = JSON.parse(await readFile(join(destination, "kujo-" + kind + ".json"), "utf8"));
    assert.equal((await request(`/v1/${kind}s/validate`, { payload: manifest })).valid, true);
    const packageFile = join(destination, "package.json");
    const packageConfig = JSON.parse(await readFile(packageFile, "utf8"));
    await mkdir(join(destination, "custom"));
    await writeFile(join(destination, "custom", "feature.mjs"), "export const feature = true;\n");
    packageConfig.files.push("custom/feature.mjs");
    await writeFile(packageFile, JSON.stringify(packageConfig));
    await run(process.execPath, ["--test"], { cwd: destination });
    await run("python3", ["package.py"], { cwd: destination });
    const dist = join(destination, "dist");
    const record = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
    const archive = join(dist, record.artifact);
    const first = await readFile(archive);
    assert.equal(record.file_count, packageConfig.files.length);
    await run("python3", ["package.py"], { cwd: destination });
    assert.deepEqual(await readFile(archive), first);
    async function upload(release) {
      const { stdout } = await run("bash", ["scripts/cms-extensions.sh", kind + ":install-zip", join(dist, release.artifact)], {
        cwd: repository, env: { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: release.sha256 },
      });
      return JSON.parse(stdout).data;
    }
    const installed = await upload(record);
    assert.equal(installed.package.sha256, record.sha256);
    assert.equal(installed.extension.status, "inactive");
    if (kind === "plugin") {
      const id = installed.extension.id;
      const route = "/v1/plugins";
      const plugin = (await request(route)).items.find(item => item.id === id);
      const settings = { service_url: "http://127.0.0.1:4319" };
      await patch(base, env, route + "/" + id, {
        status: "active", config: { ...JSON.parse(plugin.config_json), settings },
      });
      manifest.version = packageConfig.version = "0.1.1";
      await writeFile(join(destination, "kujo-plugin.json"), JSON.stringify(manifest));
      await writeFile(packageFile, JSON.stringify(packageConfig));
      await run("python3", ["package.py"], { cwd: destination });
      const next = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
      const upgrade = await upload(next);
      assert.equal(upgrade.manifest.version, "0.1.1");
      assert.equal(upgrade.extension.id, id);
      assert.equal(upgrade.extension.status, "active");
      const rollback = await upload(record);
      assert.equal(rollback.manifest.version, "0.1.0");
      assert.equal(rollback.extension.id, id);
      assert.equal(rollback.extension.status, "active");
      assert.equal(rollback.package.sha256, record.sha256);
      const restored = (await request(route)).items.find(item => item.id === id);
      assert.deepEqual(JSON.parse(restored.config_json).settings, settings);
    }
  }
});
