import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { jsonLdScript, previewEntrySchema, structuredData } from "./index.mjs";

const [command, file, origin, ...extra] = process.argv.slice(2);
try {
  if (!file || !origin || extra.length || !["validate", "render", "preview-entry"].includes(command)) {
    throw new Error("Usage: npm run cli -- validate|render CONFIG.json HTTPS_ORIGIN | preview-entry ENTRY.json HTTPS_ORIGIN");
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  let configuration;
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Configuration must be a regular file");
    const buffer = Buffer.alloc(65_537);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size === buffer.length) throw new Error("Configuration exceeds 64 KiB");
    configuration = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
  } finally { await handle.close(); }
  const preview = command === "preview-entry" ? previewEntrySchema(configuration, origin) : null;
  const result = command === "render" ? jsonLdScript(configuration, origin) :
    JSON.stringify(preview ?? structuredData(configuration, origin), null, 2);
  console.log(result);
  if (preview?.status === "invalid") process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
