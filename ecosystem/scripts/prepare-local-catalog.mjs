#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCatalog } from "../catalog/model.mjs";

const ecosystem = fileURLToPath(new URL("../", import.meta.url));
const buildDirectory = resolve(ecosystem, "dist/catalog");
const sourceDirectory = resolve(ecosystem, "catalog");
const packageInspector = resolve(ecosystem, "../scripts/read-extension-package.mjs");

const registry = JSON.parse(await readFile(join(sourceDirectory, "catalog.json"), "utf8"));
const additions = process.argv.slice(2);
if (additions.length === 0) {
  console.error("Usage: node ecosystem/scripts/prepare-local-catalog.mjs PACKAGE_CATALOG_ENTRY_JSON [...]");
  process.exit(2);
}

const copies = [];
for (const descriptor of additions) {
  const { archive, screenshot, ...metadata } = JSON.parse(await readFile(descriptor, "utf8"));
  const archivePath = resolve(dirname(descriptor), archive);
  const inspected = JSON.parse(execFileSync(process.execPath, [packageInspector, archivePath], { encoding: "utf8" }));
  const { schema, key, name, version, description, compatibility } = inspected.manifest;
  const kind = { "kujo.theme/v1": "theme", "kujo.plugin/v1": "plugin" }[schema];
  const artifactUrl = `./releases/${inspected.package.sha256}/${basename(archivePath)}`;
  const entry = {
    ...metadata,
    key, name, version, description, kind, cms_compatibility: compatibility.cms,
    artifact_url: artifactUrl,
    sha256: inspected.package.sha256,
  };
  copies.push([archivePath, artifactUrl]);
  if (screenshot) {
    const screenshotPath = resolve(dirname(descriptor), screenshot);
    if (!/\.(?:avif|webp|png|jpe?g)$/i.test(screenshotPath)) throw new Error("Screenshot must be a raster image");
    entry.screenshot_url = `./releases/${inspected.package.sha256}/${basename(screenshotPath)}`;
    copies.push([screenshotPath, entry.screenshot_url]);
  }
  registry.packages.push(entry);
}
parseCatalog(registry, "http://127.0.0.1:4376/catalog.json");

await mkdir(buildDirectory, { recursive: true });
for (const file of ["index.html", "style.css", "catalog.mjs", "model.mjs"]) {
  await cp(join(sourceDirectory, file), join(buildDirectory, file));
}
for (const [source, target] of copies) {
  const destination = join(buildDirectory, target);
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination);
}
await writeFile(join(buildDirectory, "catalog.json"), JSON.stringify(registry, null, 2) + "\n");
console.log(buildDirectory);
