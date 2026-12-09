import { readFile } from "node:fs/promises";

const [file, active = "false", expectedKind] = process.argv.slice(2);
if (!file) throw new Error("file is required");
const expectedDigest = process.env.CMS_EXTENSION_EXPECTED_SHA256 || undefined;
if (expectedDigest && !/^[a-f0-9]{64}$/i.test(expectedDigest)) {
  throw new Error("CMS_EXTENSION_EXPECTED_SHA256 must be a 64-character hexadecimal digest");
}
process.stdout.write(JSON.stringify({
  data_base64: (await readFile(file)).toString("base64"),
  activate: active === "active" || active === "true",
  expected_kind: expectedKind,
  expected_sha256: expectedDigest,
}));
