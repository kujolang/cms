import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { auditSite, renderMetadata } from "./index.mjs";

const [command, first, second, ...options] = process.argv.slice(2);
function auditOptions(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--probe" && !result.probe) result.probe = true;
    else if (args[index] === "--discovery" && !result.discovery) result.discovery = true;
    else if (args[index] === "--localization" && !result.localizationOrigin && args[index + 1] && !args[index + 1].startsWith("--")) {
      result.localizationOrigin = args[++index];
    } else if (args[index] === "--max-entries" && result.maxEntries === undefined && /^[1-9]\d{0,2}$/u.test(args[index + 1] ?? "")) {
      result.maxEntries = Number(args[++index]);
    } else throw new Error("Set --probe, --discovery, --localization ORIGIN and --max-entries LIMIT at most once");
  }
  return result;
}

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
  if (command === "audit" && first && second) {
    output = await auditSite({ cmsOrigin: first, siteOrigin: second, ...auditOptions(options) });
  } else if (command === "render" && first && second && !options.length) {
    output = renderMetadata(await configuration(first), await configuration(second));
  } else {
    throw new Error("Usage: npm run cli -- audit CMS_ORIGIN PUBLIC_ORIGIN [--probe] [--discovery] [--localization ORIGIN] [--max-entries LIMIT] | render TEMPLATE.json VALUES.json");
  }
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
