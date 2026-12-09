import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { contrastRatio, updateReview } from "./index.mjs";

const [command, file, path, key, status, ...extra] = process.argv.slice(2);
try {
  if (command === "contrast" && file && path && key === undefined) {
    console.log(contrastRatio(file.split(",").map(Number), path.split(",").map(Number)).toFixed(2));
  } else if (command === "status" && file && path && key && status && !extra.length) {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) throw new Error("Review must be a regular JSON report");
      const buffer = Buffer.alloc(1_048_577);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size === buffer.length) throw new Error("Review report exceeds 1 MiB");
      const report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
      console.log(JSON.stringify(updateReview(report, path, key, status), null, 2));
    } finally { await handle.close(); }
  } else throw new Error("Usage: npm run cli -- contrast RGB RGB | status REPORT.json PAGE_PATH FINDING_KEY open|reviewed|resolved");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
