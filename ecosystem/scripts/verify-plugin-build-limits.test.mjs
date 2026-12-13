import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ecosystem = fileURLToPath(new URL("../", import.meta.url));
const { missions } = JSON.parse(await readFile(join(ecosystem, "mission.json"), "utf8"));

async function checkRejectedBuild(t, release, updateFile, expectedError) {
  const receipt = await readFile(join(ecosystem, release.receipt));
  const { artifact } = JSON.parse(receipt);
  const path = join(ecosystem, release.directory, artifact);
  const bits = await readFile(path);
  const scratch = await mkdtemp(join(tmpdir(), "cms-package-bound-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  execFileSync("unzip", ["-q", path, "-d", scratch]);
  const dist = join(scratch, "dist");
  const saved = join(dist, artifact);
  const sidecar = join(dist, "release.json");
  await mkdir(dist);
  await writeFile(saved, bits);
  await writeFile(sidecar, receipt);
  await updateFile(join(scratch, "README.md"));
  const configuration = JSON.parse(await readFile(join(scratch, "package.json")));
  const usePython = configuration.scripts.package.includes("python3");
  const run = spawnSync(usePython ? "python3" : process.execPath,
    [usePython ? "scripts/package.py" : "scripts/package.mjs"],
    { cwd: scratch, encoding: "utf8", timeout: 15_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, expectedError);
  assert.deepEqual(await readFile(saved), bits);
  assert.deepEqual(await readFile(sidecar), receipt);
}

const plugins = missions.filter(item => item.kind === "plugin");
for (const { id, name, release } of plugins) {
  test(`${id} ${name} preserves its previous ZIP and receipt when a build exceeds the CMS expanded limit`, t =>
    checkRejectedBuild(t, release, path => truncate(path, 64 * 1024 * 1024 + 1), /Package exceeds CMS expanded size limit/u));
}

for (const id of ["P01", "P14"]) {
  const { name, release } = plugins.find(item => item.id === id);
  test(`${name} preserves its previous ZIP and receipt when a build exceeds the CMS compressed limit`, t =>
    checkRejectedBuild(t, release, path => writeFile(path, randomBytes(17 * 1024 * 1024)), /Package exceeds CMS compressed size limit/u));
}
