import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { auditSite, renderMetadata } from "./index.mjs";

const [command, first, second, ...options] = process.argv.slice(2);
async function configuration(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 65536) throw new Error("Configuration must be a regular JSON file up to 64 KiB");
    const buffer = Buffer.alloc(65537);
    let bytes = 0;
    while (bytes < buffer.length) {
      const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes);
      if (!bytesRead) break;
      bytes += bytesRead;
    }
    if (bytes === buffer.length) throw new Error("Configuration exceeds 64 KiB");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytes)));
  } finally { await handle.close(); }
}
try {
  let output;
  if (command === "audit" && first && second && (!options.length || options.join(" ") === "--probe")) {
    output = await auditSite({ cmsOrigin: first, siteOrigin: second, probe: Boolean(options.length) });
  } else if (command === "render" && first && second && !options.length) {
    output = renderMetadata(await configuration(first), await configuration(second));
  } else {
    throw new Error("Usage: npm run cli -- audit CMS_ORIGIN PUBLIC_ORIGIN [--probe] | render TEMPLATE.json VALUES.json");
  }
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
