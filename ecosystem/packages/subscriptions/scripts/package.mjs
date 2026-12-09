import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const manifest = JSON.parse(await readFile(join(root, "kujo-plugin.json"), "utf8"));
const filename = "subscriptions-" + manifest.version + ".zip";
const packageVersion = JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;
if (packageVersion !== manifest.version) throw new Error("Manifest and package versions must match.");
const archive = join(dist, filename);
const files = [
  ".env.example", "CHANGELOG.md", "LICENSE", "README.md", "kujo-plugin.json", "package.json", "package-lock.json",
  "fixtures/plans.json", "fixtures/stripe.mjs", "scripts/package.mjs", "scripts/verify-cms.mjs",
  "scripts/verify-memberships.mjs", "src/contracts.mjs", "src/provider.mjs", "src/server.mjs", "src/service.mjs",
  "src/store.mjs", "test/subscriptions.test.mjs",
];
const staging = await mkdtemp(join(tmpdir(), "kujo-subscriptions-package-"));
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
