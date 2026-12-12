#!/usr/bin/env node
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseCatalog } from "../catalog/model.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { inspectBlueprintZip, inspectExtensionPackage, readPackageArchive } from "../../scripts/read-extension-package.mjs";

const ecosystem = fileURLToPath(new URL("../", import.meta.url));
const buildDirectory = resolve(ecosystem, "dist/catalog");
const sourceDirectory = resolve(ecosystem, "catalog");

const registry = JSON.parse(await readFile(join(sourceDirectory, "catalog.json"), "utf8"));
const includesBlueprints = process.argv.slice(2).includes("--blueprints");
const additions = process.argv.slice(2).filter(argument => argument !== "--blueprints");
if (!includesBlueprints && additions.length === 0) {
  console.error("Usage: node ecosystem/scripts/prepare-local-catalog.mjs PACKAGE_CATALOG_ENTRY_JSON [...] [--blueprints]");
  process.exit(2);
}

const copies = [];
for (const descriptor of additions) {
  const { archive, screenshot, ...metadata } = JSON.parse(await readFile(descriptor, "utf8"));
  const archivePath = resolve(dirname(descriptor), archive);
  const inspected = await inspectExtensionPackage(archivePath);
  const { schema, key, name, version, description, compatibility } = inspected.manifest;
  const kind = { "kujo.theme/v1": "theme", "kujo.plugin/v1": "plugin" }[schema];
  const artifactUrl = `./releases/${inspected.package.sha256}/${basename(archivePath)}`;
  const entry = {
    ...metadata,
    key, name, version, description, kind, cms_compatibility: compatibility.cms,
    artifact_url: artifactUrl,
    sha256: inspected.package.sha256,
  };
  copies.push([archivePath, artifactUrl, inspected.package.sha256]);
  if (screenshot) {
    const screenshotPath = resolve(dirname(descriptor), screenshot);
    if (!/\.(?:avif|webp|png|jpe?g)$/i.test(screenshotPath)) throw new Error("Screenshot must be a raster image");
    entry.screenshot_url = `./releases/${inspected.package.sha256}/${basename(screenshotPath)}`;
    copies.push([screenshotPath, entry.screenshot_url]);
  }
  registry.packages.push(entry);
}
if (includesBlueprints) {
  const blueprintSources = join(ecosystem, "blueprints");
  const artifacts = join(ecosystem, "dist", "blueprints");
  for (const directory of await readdir(blueprintSources, { withFileTypes: true })) {
    if (!directory.isDirectory()) continue;
    const source = join(blueprintSources, directory.name);
    const { value } = await loadBlueprint(join(source, "blueprint.json"));
    const archive = `${directory.name}-${value.version}.zip`;
    const receipt = JSON.parse(await readFile(join(artifacts, archive + ".json"), "utf8"));
    const file = join(artifacts, archive);
    const bytes = await readPackageArchive(file);
    if (receipt.schema !== "kujo.cms.blueprint-release/v1" || receipt.id !== value.id ||
        receipt.version !== value.version || receipt.artifact !== archive || bytes.length > 8 * 1024 * 1024 ||
        receipt.size_bytes !== bytes.length || receipt.sha256 !== createHash("sha256").update(bytes).digest("hex")) {
      throw new Error(`Invalid local blueprint release receipt for ${value.id}`);
    }
    const { manifest, fileCount } = inspectBlueprintZip(bytes);
    if (fileCount !== receipt.file_count || !isDeepStrictEqual(manifest, value)) {
      throw new Error(`Local blueprint archive does not match the source manifest for ${value.id}`);
    }
    const path = `./releases/${receipt.sha256}/${archive}`;
    const screenshot = value.media[0]?.file;
    const screenshotUrl = screenshot ? `./releases/${receipt.sha256}/${screenshot}` : undefined;
    registry.packages.push({
      kind: "blueprint", key: directory.name, name: value.name, version: value.version,
      description: `${value.name} site profile with fictional content and setup for its required extensions.`,
      category: "Site blueprints", cms_compatibility: ">=1.2.1",
      dependencies: [value.theme.key, ...value.plugins.filter(item => item.required).map(item => item.key)],
      verification: "unverified", updated_at: "2026-12-09",
      artifact_url: path, sha256: receipt.sha256, ...(screenshotUrl && { screenshot_url: screenshotUrl }),
    });
    copies.push([file, path, receipt.sha256]);
    if (screenshotUrl) copies.push([join(source, "media", screenshot), screenshotUrl]);
  }
}
parseCatalog(registry, "http://127.0.0.1:4376/catalog.json");

await mkdir(buildDirectory, { recursive: true });
for (const file of ["index.html", "style.css", "catalog.mjs", "model.mjs"]) {
  await cp(join(sourceDirectory, file), join(buildDirectory, file));
}
const staging = await mkdtemp(join(buildDirectory, ".publish-"));
try {
  for (const [source, target, expectedDigest] of copies) {
    const destination = join(buildDirectory, target);
    const staged = join(staging, "asset");
    await mkdir(dirname(destination), { recursive: true });
    if (expectedDigest) {
      const bytes = await readPackageArchive(source);
      if (createHash("sha256").update(bytes).digest("hex") !== expectedDigest) {
        throw new Error(`Archive changed during catalog preparation: ${basename(source)}`);
      }
      await writeFile(staged, bytes);
    } else {
      await cp(source, staged);
    }
    await rename(staged, destination);
  }
  const catalog = join(staging, "catalog.json");
  await writeFile(catalog, JSON.stringify(registry, null, 2) + "\n");
  await rename(catalog, join(buildDirectory, "catalog.json"));
} finally {
  await rm(staging, { recursive: true, force: true });
}
console.log(buildDirectory);
