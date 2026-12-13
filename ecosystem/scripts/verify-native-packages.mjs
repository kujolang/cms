import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixtureCms, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);
const ecosystem = join(repository, "ecosystem");
const { missions } = JSON.parse(await readFile(join(ecosystem, "mission.json")));
const available = [];
for (const mission of missions.filter(item => item.kind === "plugin" || item.kind === "theme")) {
  const root = join(ecosystem, mission.release.directory, "..");
  const pkg = JSON.parse(await readFile(join(root, "package.json")));
  if (pkg.scripts?.["test:cms"]) available.push({ mission, pkg, root });
}

async function extractExact(mission, target) {
  const receipt = JSON.parse(await readFile(join(ecosystem, mission.release.receipt)));
  const archive = join(ecosystem, mission.release.directory, receipt.artifact);
  const bytes = await readFile(archive);
  assert.equal(bytes.length, receipt.size_bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), receipt.sha256);
  await mkdir(target, { mode: 0o700 });
  const extraction = exec("unzip", ["-q", archive, "-d", target]);
  // Unzip can ask whether to continue after a disk write error. This runner has no operator.
  extraction.child.stdin.end();
  await extraction;
  const dist = join(target, "dist");
  await mkdir(dist);
  await symlink(archive, join(dist, receipt.artifact));
  await writeFile(join(dist, "release.json"), JSON.stringify(receipt));
  if (mission.kind === "theme") await writeFile(join(dist, receipt.artifact + ".sha256"), receipt.sha256 + "  " + receipt.artifact + "\n");
  return receipt;
}

for (const { mission, pkg, root } of available) {
  test(mission.id + " " + mission.name + " native runtime from exact ZIP", { timeout: 120_000 }, async t => {
    const scratch = await mkdtemp(join(tmpdir(), "cms-native-package-"));
    t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 5 }));
    const directory = join(scratch, "package");
    const receipt = await extractExact(mission, directory);
    const manifestName = mission.kind === "plugin" ? "kujo-plugin.json" : "kujo-theme.json";
    const manifest = JSON.parse(await readFile(join(directory, manifestName)));
    assert.equal(manifest.key, mission.release.key);
    assert.equal(manifest.version, mission.release.version);
    const env = {
      ...process.env, CMS_REPO: repository, CMS_REPOSITORY: repository,
      CHROME_BIN: process.env.CMS_PAGE_BUILDER_CHROMIUM,
    };
    // Node's runner adds its own context. Child package tests require a fresh runner.
    delete env.NODE_TEST_CONTEXT;
    if (mission.release.key === "content_blocks") {
      Object.assign(env, (await fixtureCms(t)).env);
    }
    if (mission.release.key === "agent_control_center") {
      const dependency = missions.find(item => item.release?.key === "automation");
      env.AUTOMATION_PACKAGE = join(scratch, "automation");
      await extractExact(dependency, env.AUTOMATION_PACKAGE);
    }
    const archivedPackage = JSON.parse(await readFile(join(directory, "package.json")));
    assert.equal(archivedPackage.scripts?.["test:cms"], pkg.scripts["test:cms"]);
    const modules = join(root, "node_modules");
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      await symlink(modules, join(directory, "node_modules"), "dir");
    }
    await exec("npm", ["run", "test:cms"], {
      cwd: directory, env, maxBuffer: 512 * 1024, timeout: 105_000,
    });
    console.log(JSON.stringify({ mission: mission.id, sha256: receipt.sha256, runtime: "native", result: "pass" }));
  });
}
