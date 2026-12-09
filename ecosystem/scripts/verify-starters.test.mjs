import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixtureCms, repository } from "../blueprints/fixture.mjs";

const run = promisify(execFile);

test("F07 starter builds are validated and installed through native CMS intake", { timeout: 45_000 }, async t => {
  const { request, env, scratch } = await fixtureCms(t);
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
    const { stdout } = await run("bash", ["scripts/cms-extensions.sh", kind + ":install-zip", archive], {
      cwd: repository, env: { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: record.sha256 },
    });
    const installed = JSON.parse(stdout).data;
    assert.equal(installed.package.sha256, record.sha256);
    assert.equal(installed.extension.status, "inactive");
  }
});
