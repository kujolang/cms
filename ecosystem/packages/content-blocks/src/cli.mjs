import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { renderDocument, validateDocument } from "./blocks.mjs";

const [action, path] = process.argv.slice(2);
try {
  if (!path || !["validate", "render"].includes(action)) throw new Error("Usage: node src/cli.mjs validate|render BLOCKS.json");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Input must be a regular file");
    const buffer = Buffer.alloc(1_024_001);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size === buffer.length) throw new Error("Input must fit within 1 MB");
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
    process.stdout.write(action === "validate" ? `Validated ${validateDocument(parsed).blocks.length} top-level blocks\n` : renderDocument(parsed) + "\n");
  } finally {
    await file.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
