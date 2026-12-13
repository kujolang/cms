import { execFileSync } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ecosystem = fileURLToPath(new URL("../", import.meta.url));
const { missions } = JSON.parse(await readFile(join(ecosystem, "mission.json"), "utf8"));
const plugins = missions.filter(item => item.kind === "plugin");

// Verify every pin before reading package content into the test environment.
execFileSync(process.execPath, [join(ecosystem, "scripts/certify.mjs"), "--artifact-check", "--summary"], { stdio: "inherit" });
const scratch = await mkdtemp(join(tmpdir(), "kp-"));
try {
  const packages = new Map();
  for (const { release } of plugins) {
    const directory = join(ecosystem, release.directory);
    const { artifact } = JSON.parse(await readFile(join(ecosystem, release.receipt), "utf8"));
    const target = join(scratch, release.key);
    await mkdir(target);
    execFileSync("unzip", ["-q", join(directory, artifact), "-d", target]);
    const dependencies = join(dirname(directory), "node_modules");
    try {
      await access(dependencies);
      await symlink(dependencies, join(target, "node_modules"), "dir");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    packages.set(release.key, target);
  }

  const env = { ...process.env, CMS_REPO: resolve(ecosystem, ".."),
    TMPDIR: scratch, CAMPAIGN_ANALYTICS_PACKAGE: packages.get("analytics") };
  let passed = 0;
  const failures = [];
  for (const [key, target] of packages) {
    let output;
    try {
      output = execFileSync("npm", ["test"], { cwd: target, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      process.stderr.write(error.stdout ?? "");
      process.stderr.write(error.stderr ?? "");
      failures.push(key);
      console.error(`Exact archive tests failed for ${key}.`);
      continue;
    }
    const count = /^ℹ pass (\d+)$/mu.exec(output);
    if (!count || Number(count[1]) === 0) {
      failures.push(key);
      console.error(`No passing tests reported for ${key}.`);
      continue;
    }
    passed += Number(count[1]);
    if (process.argv.includes("--details")) console.log(`${key} ${count[1]}`);
  }
  console.log(`${packages.size - failures.length} exact plugin ZIP suites passed (${passed} tests).`);
  if (failures.length) throw new Error("Failed exact plugin ZIP suites: " + failures.join(", "));
} finally {
  await rm(scratch, { force: true, recursive: true });
}
