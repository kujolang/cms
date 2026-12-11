import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { contrastRatio, reconcileReviews, updateReview } from "./index.mjs";

async function readReport(file) {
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
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
  } finally { await handle.close(); }
}
function rgb(value) {
  const channels = value.split(",").map(channel => channel.trim());
  if (channels.length !== 3 || channels.some(channel => !/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(channel))) {
    throw new Error("Contrast requires three explicit decimal RGB channels per color");
  }
  return channels.map(Number);
}
const [command, file, path, key, status, ...extra] = process.argv.slice(2);
try {
  if (command === "contrast" && file && path && key === undefined) {
    console.log(contrastRatio(rgb(file), rgb(path)).toFixed(2));
  } else if (command === "status" && file && path && key && status && !extra.length) {
    console.log(JSON.stringify(updateReview(await readReport(file), path, key, status), null, 2));
  } else if (command === "reconcile" && file && path && key === undefined) {
    const [previous, current] = await Promise.all([readReport(file), readReport(path)]);
    console.log(JSON.stringify(reconcileReviews(previous, current), null, 2));
  } else throw new Error("Usage: npm run cli -- contrast RGB RGB | status REPORT.json PAGE_PATH FINDING_KEY open|reviewed|resolved | reconcile PREVIOUS.json CURRENT.json");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
