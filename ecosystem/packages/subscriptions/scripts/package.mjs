import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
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
await mkdir(dist, { recursive: true });
const staging = await mkdtemp(join(dist, ".package-"));
try {
  let expandedBytes = 0;
  for (const file of files) {
    const destination = join(staging, file);
    await mkdir(dirname(destination), { recursive: true });
    const source = join(root, file);
    const info = await stat(source);
    if (!info.isFile()) throw new Error(`Invalid package file: ${file}`);
    expandedBytes += info.size;
    if (expandedBytes > 64 * 1024 * 1024) throw new Error("Package exceeds CMS expanded size limit.");
    await copyFile(source, destination);
    if ((await stat(destination)).size !== info.size) throw new Error(`Package file changed during build: ${file}`);
    const fixedTime = new Date("2026-01-01T00:00:00Z");
    await utimes(destination, fixedTime, fixedTime);
  }
  const stagedArchive = join(staging, filename);
  execFileSync("zip", ["-qX", stagedArchive, ...files], {
    cwd: staging,
    env: { ...process.env, TZ: "UTC" },
    stdio: "inherit",
  });
  if ((await stat(stagedArchive)).size > 16 * 1024 * 1024) throw new Error("Package exceeds CMS compressed size limit.");
  const bytes = await readFile(stagedArchive);
  const stagedReceipt = join(staging, "release.json");
  await writeFile(stagedReceipt, JSON.stringify({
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
  await rename(stagedArchive, archive);
  await rename(stagedReceipt, join(dist, "release.json"));
  process.stdout.write(archive + "\n");
} finally {
  await rm(staging, { recursive: true, force: true });
}
