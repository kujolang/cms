#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const [catalogPath, artifactDirectory, ...selectors] = process.argv.slice(2);
const api = process.env.CMS_BASE_URL;
const token = process.env.CMS_API_TOKEN;
if (!catalogPath || !artifactDirectory || !selectors.length || !api || !token) {
  console.error("Usage: CMS_BASE_URL=... CMS_API_TOKEN=... node ecosystem/scripts/check-live-catalog.mjs CATALOG ARTIFACT_DIR KEY[@VERSION] [...]");
  process.exit(2);
}
const base = new URL(api);
if (!["127.0.0.1", "[::1]", "localhost"].includes(base.hostname) || !["http:", "https:"].includes(base.protocol)) {
  throw new Error("This check installs packages in a disposable loopback CMS");
}
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
if (catalog.schema !== "kujo.cms.catalog/v1") throw new Error("Unsupported catalog");
const executable = fileURLToPath(new URL("../../scripts/cms-extensions.sh", import.meta.url));

const discovery = [
  ["/v1/contract", false, 200],
  ["/v1/openapi.json", false, 200],
  ["/v1/extensions/contracts", false, 200],
  ["/v1/extensions/catalog", false, 200],
  ["/v1/extensions/manage", false, 401],
  ["/v1/extensions/manage", true, 200],
  ["/v1/extensions/navigation", true, 200],
  ["/v1/extensions/ai", true, 200],
  ["/v1/abilities", true, 200],
  ["/v1/ai/connectors", true, 200],
];
for (const [path, authenticated, expected] of discovery) {
  const response = await fetch(new URL(path, base), {
    headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  await response.body?.cancel();
  if (response.status !== expected) throw new Error(`${path}: expected ${expected}, received ${response.status}`);
  console.log(`GET ${path} ${expected} ${authenticated ? "operator" : "anonymous"}`);
}

for (const selector of selectors) {
  const [key, version, ...extra] = selector.split("@");
  if (!key || version === "" || extra.length) throw new Error(`Invalid release selector ${selector}`);
  const matches = catalog.packages.filter(item => item.key === key && (!version || item.version === version));
  if (matches.length !== 1) throw new Error(`Select one catalog release for ${selector} using KEY@VERSION`);
  const entry = matches[0];
  if (!["theme", "plugin"].includes(entry.kind) || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    throw new Error(`No digest-pinned extension archive for ${key}`);
  }
  const filename = basename(new URL(entry.artifact_url, base).pathname);
  if (!filename.endsWith(".zip")) throw new Error(`Expected ZIP for ${key}`);
  const env = { ...process.env, CMS_EXTENSION_EXPECTED_SHA256: entry.sha256 };
  const output = execFileSync("bash", [executable, `${entry.kind}:install-zip`, join(artifactDirectory, filename)], {
    env,
    timeout: 30000,
    encoding: "utf8",
  });
  const { manifest, package: receipt, extension } = JSON.parse(output).data;
  if (manifest.key !== key || manifest.version !== entry.version ||
      receipt.sha256 !== entry.sha256 || extension.status !== "inactive") {
    throw new Error(`CMS did not return the expected inactive release for ${key}`);
  }
  console.log(`Installed ${entry.kind} ${key}@${entry.version} with matching digest and inactive status`);
}
