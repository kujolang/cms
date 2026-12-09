import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixtureCms, patch, repository } from "../blueprints/fixture.mjs";

const run = promisify(execFile);
const standaloneEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));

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
    await run(process.execPath, ["--test"], { cwd: destination, env: standaloneEnv });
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

test("all specialized starters build, run their feature fixtures, and install through native CMS", { timeout: 90_000 }, async t => {
  const { request, env, scratch } = await fixtureCms(t);
  const variants = {
    "content-theme": ["theme", "article"],
    "commerce-theme": ["theme", "product"],
    "browser-plugin": ["plugin", "browser"],
    "webhook-plugin": ["plugin", "webhook"],
    "hybrid-plugin": ["plugin", "hybrid"],
    "agent-plugin": ["plugin", "connector"],
  };
  for (const [profile, [kind, extensionType]] of Object.entries(variants)) {
    const destination = join(scratch, profile);
    const key = "fixture_" + profile.replaceAll("-", "_");
    await run(process.execPath, ["ecosystem/scripts/new-extension.mjs", profile, key, destination], { cwd: repository });
    const manifest = JSON.parse(await readFile(join(destination, "kujo-" + kind + ".json"), "utf8"));
    if (kind === "theme") assert.deepEqual(manifest.content_types, [extensionType]);
    else assert.equal(manifest.runtime, extensionType);
    if (profile === "webhook-plugin") assert.deepEqual(manifest.events, ["entry.published"]);
    if (profile === "agent-plugin") assert.equal(manifest.abilities[0].permission, "admin.plugins");
    const validation = await request(`/v1/${kind}s/validate`, { payload: manifest });
    assert.equal(validation.valid, true);
    const runtime = await run(process.execPath, ["--test"], { cwd: destination, env: standaloneEnv });
    assert.match(runtime.stdout, /starter runs its declared profile/u);
    await run("npm", ["run", "build"], { cwd: destination });
    await run("python3", ["package.py"], { cwd: destination });
    const record = JSON.parse(await readFile(join(destination, "dist", "release.json"), "utf8"));
    const { stdout } = await run("bash", ["scripts/cms-extensions.sh", kind + ":install-zip", join(destination, "dist", record.artifact)], {
      cwd: repository, env: { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: record.sha256 },
    });
    const result = JSON.parse(stdout).data;
    assert.equal(result.kind, kind);
    assert.equal(result.manifest.key, key);
    assert.equal(result.extension.status, "inactive");
    assert.equal(result.package.sha256, record.sha256);
  }
});

test("isolated developer command seeds actual CMS content and invokes a native Ability", { timeout: 90_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), "f07-dev-check-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  for (const profile of ["content-theme", "commerce-theme", "agent-plugin"]) {
    const destination = join(scratch, profile);
    await run(process.execPath, ["ecosystem/scripts/new-extension.mjs", profile, "fixture_dev", destination], { cwd: repository });
    const { stdout } = await run(process.execPath, ["ecosystem/scripts/dev-extension.mjs", destination, "--check"], {
      cwd: repository, env: { ...standaloneEnv, CMS_BASE_URL: "https://unused.example.test", CMS_DB_PATH: join(scratch, "forbidden.db") },
    });
    const receipt = JSON.parse(stdout);
    assert.match(receipt.cms, /^http:\/\/127\.0\.0\.1:\d+$/u);
    assert.match(receipt.preview, /^http:\/\/127\.0\.0\.1:\d+$/u);
    assert.notEqual(receipt.cms, receipt.preview);
    await assert.rejects(stat(receipt.database), { code: "ENOENT" });
    await assert.rejects(stat(receipt.token_file), { code: "ENOENT" });
    await assert.rejects(stat(join(scratch, "forbidden.db")), { code: "ENOENT" });
  }
});

test("developer preview stays local and reliably tears down on interrupt", { timeout: 45_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), "f07-live-dev-"));
  const destination = join(scratch, "preview");
  let service;
  t.after(async () => {
    if (service && service.exitCode === null && service.signalCode === null) {
      const exit = once(service, "exit");
      service.kill("SIGTERM");
      await exit;
    }
    await rm(scratch, { recursive: true, force: true });
  });
  await run(process.execPath, ["ecosystem/scripts/new-extension.mjs", "theme", "fixture_preview", destination], { cwd: repository });
  service = spawn(process.execPath, ["ecosystem/scripts/dev-extension.mjs", destination], {
    cwd: repository, env: standaloneEnv, stdio: ["ignore", "pipe", "inherit"],
  });
  const exit = once(service, "exit");
  const terminal = createInterface({ input: service.stdout });
  const [line] = await Promise.race([
    once(terminal, "line"), exit.then(([code]) => { throw new Error("Preview exited before startup with code " + code); }),
  ]);
  const receipt = JSON.parse(line);
  assert.equal((await stat(receipt.token_file)).mode & 0o777, 0o600);
  assert.match(await (await fetch(receipt.preview)).text(), /fixture preview/u);
  service.kill("SIGTERM");
  assert.deepEqual(await exit, [0, null]);
  terminal.close();
  await assert.rejects(stat(receipt.database), { code: "ENOENT" });
});
