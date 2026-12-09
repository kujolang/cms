#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

const inspectScript = fileURLToPath(new URL("../../scripts/read-extension-package.mjs", import.meta.url));
const [command, archive, metadata] = process.argv.slice(2);
if (!["record", "verify"].includes(command) || !archive || (command === "verify" && !metadata)) {
  console.error("Usage: node ecosystem/scripts/package-release.mjs record ZIP | verify ZIP RELEASE_JSON");
  process.exit(2);
}

try {
  const inspected = JSON.parse(execFileSync(process.execPath, [inspectScript, archive], { encoding: "utf8" }));
  const { schema, key, version } = inspected.manifest;
  const kind = { "kujo.theme/v1": "theme", "kujo.plugin/v1": "plugin" }[schema];
  if (!kind || typeof key !== "string" || !key || typeof version !== "string" || !version) {
    throw new Error("The archive needs a portable theme or plugin identity");
  }
  const release = {
    schema: "kujo.cms.extension-release/v1",
    kind, key, version,
    artifact: basename(archive),
    sha256: inspected.package.sha256,
    size_bytes: inspected.package.size_bytes,
    file_count: inspected.package.file_count,
    expanded_bytes: inspected.package.uncompressed_bytes,
  };
  if (command === "verify") {
    const expected = JSON.parse(readFileSync(metadata, "utf8"));
    for (const [field, value] of Object.entries(release)) {
      if (expected?.[field] !== value) throw new Error(`Release metadata mismatch for ${field}`);
    }
  }
  process.stdout.write(JSON.stringify(release, null, 2) + "\n");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
