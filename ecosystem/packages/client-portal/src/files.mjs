import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";

export async function privateRoot(path) {
  const original = await lstat(path);
  if (!original.isDirectory() || original.isSymbolicLink() || (original.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && original.uid !== process.getuid())) throw new Error("Use an operator-owned private directory");
  return realpath(path);
}
export async function loadFile(root, record) {
  const handle = await open(join(root, record.filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size !== record.bytes || (metadata.mode & 0o077) !== 0 ||
        (typeof process.getuid === "function" && metadata.uid !== process.getuid())) throw new Error("Invalid private file");
    const contents = Buffer.alloc(record.bytes + 1);
    let offset = 0;
    while (offset < contents.length) {
      const { bytesRead } = await handle.read(contents, offset, contents.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== record.bytes) throw new Error("Private file size changed");
    const bytes = contents.subarray(0, offset);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== record.sha256) throw new Error("Private file digest mismatch");
    return bytes;
  } finally {
    await handle.close();
  }
}
