import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { compileDefinition, validateFields } from "./fields.mjs";
import { createFieldWorkflow } from "./cms.mjs";

const [command, ...args] = process.argv.slice(2);
const usage = "Usage: npm run --silent cli -- definition <schema.json> | validate <schema.json> <values.json> | " +
  "preview <model-id> <entry-id> <values.json> | apply <model-id> <entry-id> <values.json> [expected-version]";

async function readJsonFile(path) {
  if (!path) throw new Error(usage);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Input must be a regular file.");
    if (info.size > 128 * 1024) throw new Error("JSON input exceeds 128 KiB.");
    const buffer = Buffer.alloc(128 * 1024 + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await file.read({ buffer, offset: used, length: buffer.length - used });
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used === buffer.length) throw new Error("JSON input exceeds 128 KiB.");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used)));
  } finally { await file.close(); }
}

async function run() {
  if (!command || command === "--help") return usage;
  if (command === "definition" && args.length === 1) {
    compileDefinition(await readJsonFile(args[0]));
    return { valid: true };
  }
  if (command === "validate" && args.length === 2) {
    return validateFields(await readJsonFile(args[0]), await readJsonFile(args[1]));
  }
  if (["preview", "apply"].includes(command) && args.length >= 3 && args.length <= 4) {
    const workflow = createFieldWorkflow({ cmsOrigin: process.env.CMS_BASE_URL ?? "http://127.0.0.1:4200", bearer: process.env.CMS_API_TOKEN });
    return workflow({ contentTypeId: Number(args[0]), entryId: Number(args[1]), values: await readJsonFile(args[2]),
      apply: command === "apply", expectedVersion: args[3] });
  }
  throw new Error(usage);
}

try {
  const output = await run();
  process.stdout.write((typeof output === "string" ? output : JSON.stringify(output, null, 2)) + "\n");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
