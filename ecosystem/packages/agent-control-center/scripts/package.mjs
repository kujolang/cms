import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const manifest = JSON.parse(await readFile(join(root, "kujo-plugin.json"), "utf8"));
const filename = "agent-control-center-" + manifest.version + ".zip";
const packageVersion = JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;
if (packageVersion !== manifest.version) throw new Error("Manifest and package versions must match.");
const archive = join(dist, filename);
const files = [
  ".env.example", "CHANGELOG.md", "LICENSE", "README.md", "kujo-plugin.json", "package.json", "fixtures/registry.json",
  "scripts/package.mjs", "scripts/verify-cms.mjs", "scripts/verify-evidence.mjs", "src/index.html", "src/styles.css",
  "src/browser.mjs", "src/cms.mjs", "src/contracts.mjs", "src/evidence.mjs", "src/server.mjs", "test/control.test.mjs",
];
const staging = await mkdtemp(join(tmpdir(), "kujo-agent-control-center-package-"));
try {
  await mkdir(dist, { recursive: true });
  let expandedBytes = 0;
  for (const file of files) {
    const destination = join(staging, file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(root, file), destination);
    expandedBytes += (await stat(destination)).size;
    const fixedTime = new Date("2026-01-01T00:00:00Z");
    await utimes(destination, fixedTime, fixedTime);
  }
  const stagedArchive = join(staging, filename);
  execFileSync("zip", ["-qX", stagedArchive, ...files], {
    cwd: staging,
    env: { ...process.env, TZ: "UTC" },
    stdio: "inherit",
  });
  const bytes = await readFile(stagedArchive);
  await writeFile(archive, bytes);
  await writeFile(join(dist, "release.json"), JSON.stringify({
    schema: "kujo.cms.extension-release/v1",
    kind: "plugin",
    key: manifest.key,
    version: manifest.version,
    artifact: filename,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size_bytes: bytes.length,
    file_count: files.length,
    expanded_bytes: expandedBytes,
  }, null, 2) + "\n");
  process.stdout.write(archive + "\n");
} finally {
  await rm(staging, { recursive: true, force: true });
}
