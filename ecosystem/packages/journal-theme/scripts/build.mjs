import { stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { manifest } from "../app/cms.mjs";
import { createJournal } from "../server.mjs";

const paths = new Set([
  ...Object.values(manifest.entrypoints),
  ...Object.values(manifest.templates),
  ...Object.values(manifest.assets).flat(),
  "app/cms.mjs",
  "scripts/seed.mjs",
]);
for (const path of paths) {
  const url = new URL(`../${path}`, import.meta.url);
  const metadata = await stat(url);
  assert(metadata.isFile() && metadata.size > 0, `Missing or empty asset ${path}`);
  if (path.endsWith(".mjs")) {
    const checked = spawnSync(process.execPath, ["--check", path], { stdio: "inherit" });
    assert.equal(checked.status, 0, `Invalid source ${path}`);
  }
}
const server = createJournal();
assert(server.listeners("request").length === 1, "Journal did not initialize");
console.log(`Journal ${manifest.version} built successfully`);
