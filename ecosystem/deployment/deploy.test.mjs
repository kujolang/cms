import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createDeployment, validateConfig } from "./deploy.mjs";

const image = "sha256:" + "8".repeat(64);
const releaseTool = fileURLToPath(new URL("../scripts/package-release.mjs", import.meta.url));
const buildZip = `
import json, sys, zipfile
key, version, shape_json = sys.argv[2:]
shape = json.loads(shape_json)
name = "cms-" + key + "-theme"
journal = key == "journal"
with zipfile.ZipFile(sys.argv[1], "w") as package:
    package.writestr("kujo-theme.json", json.dumps({
        "schema": "kujo.theme/v1", "key": key, "version": version,
        "entrypoints": {"web": shape.get("entrypoint", "server.mjs")}
    }))
    package.writestr("package.json", json.dumps({
        "name": name, "version": version, "type": "module",
        "scripts": {
          "test": "node --test",
          "build": "node scripts/build.mjs" if journal else "node --check server.mjs && node --check app/theme.mjs"
        },
        **shape.get("dependencies", {})
    }))
    if journal or shape.get("lock"):
        package.writestr("package-lock.json", json.dumps({
          "name": name, "version": version, "lockfileVersion": 3, "packages": {"": {"name": name, "version": version}}
        }))
    else:
        for bundled in ["app/theme.mjs", "kit.mjs", "_theme-kit/index.mjs", "_theme-kit/server.mjs"]:
            if bundled != shape.get("omit"):
                package.writestr(bundled, "export {}")
    package.writestr("server.mjs", "throw new Error('fixture theme must never run in the host process')")
`;

function configuration(root, overrides = {}) {
  return validateConfig({
    site: "journal-fixture", state_dir: ".state", network: "fixture-delivery",
    image, cms_url: "http://cms-delivery:4200", site_url: "http://127.0.0.1:4381",
    port: 4381, preflight_text: "Published fixture", ...overrides,
  }, root);
}

async function archive(root, version, key = "journal", shape = {}) {
  const zip = join(root, `${key}-${version}.zip`);
  const receipt = join(root, `${key}-${version}.json`);
  execFileSync("python3", ["-c", buildZip, zip, key, version, JSON.stringify(shape)]);
  const metadata = execFileSync(process.execPath, [releaseTool, "record", zip], { encoding: "utf8" });
  await writeFile(receipt, metadata);
  return { zip, receipt, digest: JSON.parse(metadata).sha256 };
}

async function listen(t, server) {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  return "http://127.0.0.1:" + server.address().port;
}

test("promotion and rollback switch the served response across Journal and theme-kit runtimes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "theme-deployment-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixtures = new Map();
  const builds = [];
  let starts = 0;
  let refuseStart = false;
  const engine = {
    check() {},
    async build(source, _name, profile) {
      const manifest = JSON.parse(await readFile(join(source, "kujo-theme.json"), "utf8"));
      builds.push([manifest.key, profile]);
    },
    async start(source, _name, profile) {
      if (refuseStart) throw new Error("Fixture runtime provisioning failed.");
      const id = (++starts).toString().padStart(64, "0");
      const { key, version } = JSON.parse(await readFile(join(source, "kujo-theme.json"), "utf8"));
      assert.equal(profile, key === "journal" ? "journal" : "theme-kit");
      const origin = await listen(t, createServer((_request, response) => {
        response.writeHead(200, {
          "content-type": "text/html",
          "content-security-policy": "default-src 'self'",
          "set-cookie": "fixture=must-not-forward",
        }).end(`Published fixture ${key} ${version}`);
      }));
      fixtures.set(id, origin);
      return id;
    },
    origin(id) {
      if (!fixtures.has(id)) throw new Error("Runtime is missing.");
      return fixtures.get(id);
    },
    remove(id) { fixtures.delete(id); },
  };

  const deploy = await createDeployment(configuration(root), engine);
  const url = await listen(t, deploy.gateway());
  assert.equal((await fetch(url)).status, 503);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  const versions = [];
  for (const [key, version] of [["journal", "1.0.0"], ["editorial", "1.1.0"], ["journal", "1.2.0"]]) {
    const candidate = await archive(root, version, key);
    const prepared = await deploy.prepare(candidate.zip, candidate.receipt);
    assert.equal(prepared.release.sha256, candidate.digest);
    versions.push(candidate.digest);
  }
  assert.deepEqual(builds, [["journal", "journal"], ["editorial", "theme-kit"], ["journal", "journal"]]);
  const [initial, update, third] = versions;
  await assert.rejects(deploy.promote(initial), /exact preview digest/);
  await deploy.preview(initial);
  assert.equal((await fetch(url)).status, 503);
  await deploy.promote(initial);
  const active = await fetch(url);
  assert.equal(active.headers.get("set-cookie"), null);
  assert.equal(active.headers.get("content-security-policy"), "default-src 'self'");
  assert.equal(active.headers.get("cache-control"), "no-store");
  assert.equal(await active.text(), "Published fixture journal 1.0.0");
  refuseStart = true;
  await assert.rejects(deploy.preview(update), /provisioning failed/);
  assert.equal((await deploy.state()).preview, null);
  assert.equal(await (await fetch(url)).text(), "Published fixture journal 1.0.0");
  refuseStart = false;
  await deploy.preview(update);
  assert.equal(await (await fetch(url)).text(), "Published fixture journal 1.0.0");
  await deploy.promote(update);
  assert.equal(await (await fetch(url)).text(), "Published fixture editorial 1.1.0");
  await deploy.rollback(initial);
  assert.equal(await (await fetch(url)).text(), "Published fixture journal 1.0.0");
  await deploy.preview(third);
  await deploy.promote(third);
  assert.equal((await deploy.state()).retired.digest, update);
  await assert.rejects(deploy.preview(update), /prune/);
  assert.deepEqual(await deploy.prune(), { pruned: update });
  assert.equal(fixtures.size, 2);
});

test("approved digest and filesystem integrity are prerequisites for a preview", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "theme-deployment-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = configuration(root);
  const candidate = await archive(root, "1.0.0");
  const metadata = JSON.parse(await readFile(candidate.receipt, "utf8"));
  await writeFile(candidate.receipt, JSON.stringify({ ...metadata, sha256: "0".repeat(64) }));
  let builds = 0;
  const deploy = await createDeployment(config, { check() {}, build() { builds += 1; } });
  await assert.rejects(deploy.prepare(candidate.zip, candidate.receipt), /metadata mismatch for sha256/);
  assert.equal(builds, 0);
  await writeFile(candidate.receipt, JSON.stringify(metadata));
  const first = await deploy.prepare(candidate.zip, candidate.receipt);
  assert.deepEqual(await deploy.prepare(candidate.zip, candidate.receipt), first);
  assert.equal(builds, 1);
  const source = join(config.state_dir, "releases", candidate.digest, "source", "server.mjs");
  await writeFile(source, "changed");
  await assert.rejects(deploy.preview(candidate.digest), /source differs from its build receipt/);
  await chmod(config.state_dir, 0o755);
  await assert.rejects(createDeployment(config), /mode 0700/);
});

test("deployment configuration requires a pinned image and prevents secrets in the CMS origin", () => {
  assert.throws(() => configuration("/tmp", { image: "node:latest" }), /Invalid deployment configuration/);
  assert.throws(() => configuration("/tmp", { cms_url: "https://operator:password@cms.example.test" }), /without credentials/);
  assert.throws(() => configuration("/tmp", { site: undefined }), /Invalid deployment configuration/);
});

test("theme-kit admission rejects unreviewed keys, dependencies, lockfiles, and unsupported entrypoints", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "theme-profile-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const deploy = await createDeployment(configuration(root), {
    check() {},
    build() { assert.fail("A rejected package must never reach the isolated build."); },
  });
  const fixtures = [
    ["unreviewed", {}, /reviewed theme profiles/],
    ["editorial", { entrypoint: "custom.mjs" }, /reviewed entrypoint/],
    ["editorial", { dependencies: { optionalDependencies: { unknown: "1.0.0" } } }, /zero-dependency policy/],
    ["editorial", { lock: true }, /does not install npm dependencies/],
    ["editorial", { omit: "_theme-kit/index.mjs" }, /_theme-kit\/index.mjs/],
  ];
  for (const [index, [key, shape, error]] of fixtures.entries()) {
    const candidate = await archive(root, `2.0.${index}`, key, shape);
    await assert.rejects(deploy.prepare(candidate.zip, candidate.receipt), error);
  }
});
