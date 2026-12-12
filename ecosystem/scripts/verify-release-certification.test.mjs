import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readPackageArchive } from "../../scripts/read-extension-package.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value));

async function scratchDirectory(t) {
  const scratch = await mkdtemp(join(await realpath(tmpdir()), "cms-release-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  return scratch;
}

async function copyFixture(scratch, relative) {
  const destination = join(scratch, relative);
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(root, relative), destination, { recursive: true });
}

test("archive inspection rejects oversized and non-file inputs before reading them", async t => {
  const scratch = await scratchDirectory(t);
  const oversized = join(scratch, "large.zip");
  await writeFile(oversized, "");
  await truncate(oversized, 16 * 1024 * 1024 + 1);
  await assert.rejects(readPackageArchive(oversized), /16 MB or smaller/u);
  await assert.rejects(readPackageArchive(scratch), /regular file/u);
});

test("certification binds detached receipts to packed identities and distinguishes pending acceptance", async t => {
  const scratch = await scratchDirectory(t);
  const ecosystem = join(scratch, "ecosystem");
  for (const path of [
    "scripts/read-extension-package.mjs",
    "ecosystem/blueprints/manifest.mjs",
    "ecosystem/deployment/qualification.mjs",
    "ecosystem/evidence/theme-deployment-2026-12-09.json",
    "ecosystem/mission.json",
    "ecosystem/scripts/certify.mjs",
  ]) await copyFixture(scratch, path);
  const ledgerPath = join(ecosystem, "mission.json");
  const ledger = await readJson(ledgerPath);
  const files = new Map();
  for (const { id, release } of ledger.missions) {
    if (!release) continue;
    const receiptPath = join(ecosystem, release.receipt);
    await copyFixture(scratch, join("ecosystem", release.receipt));
    const receipt = await readJson(receiptPath);
    const archive = join(release.directory, receipt.artifact);
    await copyFixture(scratch, join("ecosystem", archive));
    files.set(id, { archive: join(ecosystem, archive), receiptPath, receipt });
  }

  function certify(...args) {
    const result = spawnSync(process.execPath, [join(ecosystem, "scripts/certify.mjs"), "--summary", ...args], {
      encoding: "utf8", timeout: 30_000,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);
    return { status: result.status, summary: JSON.parse(result.stdout) };
  }

  const baseline = certify();
  assert.equal(baseline.status, 0);
  assert.equal(baseline.summary.certified, 99);
  assert.equal(baseline.summary.candidateArtifacts, 90);

  const pending = ledger.missions.find(({ kind }) => kind === "infrastructure");
  pending.blockers = ["Awaiting review"];
  await writeJson(ledgerPath, ledger);
  assert.equal(certify().status, 1);
  const artifactOnly = certify("--artifact-check");
  assert.equal(artifactOnly.status, 0);
  assert.ok(artifactOnly.summary.pending > 0);
  assert.equal(artifactOnly.summary.candidateArtifacts, 90);

  async function useOtherArchive(targetId, sourceId) {
    const target = files.get(targetId);
    const source = files.get(sourceId);
    await copyFile(source.archive, target.archive);
    const { sha256, size_bytes, file_count, expanded_bytes } = source.receipt;
    await writeJson(target.receiptPath, { ...target.receipt, sha256, size_bytes, file_count, expanded_bytes });
  }
  await useOtherArchive("T01", "T02");
  await useOtherArchive("B01", "B02");
  const wrongCount = files.get("B03");
  await writeJson(wrongCount.receiptPath, { ...wrongCount.receipt, file_count: wrongCount.receipt.file_count + 1 });
  const mismatched = certify("--artifact-check");
  assert.equal(mismatched.status, 1);
  assert.deepEqual(mismatched.summary.invalidArtifacts, [
    { id: "T01", reason: "Theme manifest identity differs from the receipt" },
    { id: "B01", reason: "Blueprint manifest identity differs from the receipt" },
    { id: "B03", reason: "Blueprint archive contents differ from the receipt" },
  ]);
});

test("catalog publishes the verified blueprint bytes and preserves its registry on manifest drift", async t => {
  const scratch = await scratchDirectory(t);
  const source = "ecosystem/blueprints/online-magazine";
  const archive = "ecosystem/dist/blueprints/online-magazine-1.0.0.zip";
  const script = "ecosystem/scripts/prepare-local-catalog.mjs";
  for (const path of ["scripts/read-extension-package.mjs", "ecosystem/blueprints/manifest.mjs",
    "ecosystem/catalog", source, archive, archive + ".json", script]) await copyFixture(scratch, path);
  const build = () => spawnSync(process.execPath, [join(scratch, script), "--blueprints"], {
    encoding: "utf8", timeout: 30_000,
  });
  const directory = join(scratch, "ecosystem/dist/catalog");
  const output = join(directory, "catalog.json");
  const initial = build();
  assert.equal(initial.status, 0, initial.stderr);
  const published = await readFile(output, "utf8");
  const entry = JSON.parse(published).packages.find(item => item.key === "online-magazine");
  const bytes = await readFile(join(directory, entry.artifact_url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256);

  const path = join(scratch, source, "blueprint.json");
  const changed = await readJson(path);
  changed.name += " Preview";
  await writeJson(path, changed);
  const stale = build();
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Local blueprint archive does not match the source manifest for B01/u);
  assert.equal(await readFile(output, "utf8"), published);
});
