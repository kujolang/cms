import { readFile, stat } from "node:fs/promises";

const [file, active = "false", expectedKind, replacementFile] = process.argv.slice(2);
if (!file) throw new Error("file is required");
const expectedDigest = process.env.CMS_EXTENSION_EXPECTED_SHA256 || undefined;
if (expectedDigest && !/^[a-f0-9]{64}$/i.test(expectedDigest)) {
  throw new Error("CMS_EXTENSION_EXPECTED_SHA256 must be a 64-character hexadecimal digest");
}
const archiveInfo = await stat(file);
if (!archiveInfo.isFile() || archiveInfo.size < 1 || archiveInfo.size > 16 * 1024 * 1024) {
  throw new Error("The archive must be a regular ZIP file between 1 byte and 16 MiB");
}
let replacement;
if (replacementFile) {
  if (!expectedDigest || expectedKind !== "plugin" || active !== "false") throw new Error("Plugin replacement requires a pinned archive");
  if ((await stat(replacementFile)).size > 72 * 1024) throw new Error("Replacement options exceed 72 KiB");
  replacement = JSON.parse(await readFile(replacementFile, "utf8"));
}
process.stdout.write(JSON.stringify({
  data_base64: (await readFile(file)).toString("base64"),
  activate: active === "active" || active === "true",
  expected_kind: expectedKind,
  expected_sha256: expectedDigest,
  replacement,
}));
