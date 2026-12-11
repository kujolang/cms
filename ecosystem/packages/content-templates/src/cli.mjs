import { constants } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { join } from "node:path";
import { createTemplateWorkflow } from "./cms.mjs";
import { inspectTemplate, prepareTemplate } from "./templates.mjs";

const [command, ...args] = process.argv.slice(2);
const usage = "Usage: npm run --silent cli -- list <directory> | inspect <template.json> | render <template.json> <inputs.json> <slug> | " +
  "preview <template.json> <inputs.json> <slug> | apply <template.json> <inputs.json> <slug> [preview-signature]";

async function load(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 128 * 1024) throw new Error("Use a regular template or input JSON file up to 128 KiB.");
    const buffer = Buffer.alloc(128 * 1024 + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read({ buffer, offset: size, length: buffer.length - size });
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size === buffer.length) throw new Error("Template or inputs exceed 128 KiB.");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
  } finally { await file.close(); }
}

async function run() {
  if (!command || command === "--help") return usage;
  if (command === "inspect" && args.length === 1) return inspectTemplate(await load(args[0]));
  if (command === "list" && args.length === 1) {
    const files = [];
    for await (const file of await opendir(args[0])) {
      if (!file.isFile() || !file.name.endsWith(".template.json")) continue;
      if (files.length === 100) throw new Error("A template directory can contain at most 100 templates.");
      files.push(file);
    }
    const templates = [];
    for (const file of files.sort((left, right) => left.name.localeCompare(right.name))) {
      const { key, name, version, content_type } = inspectTemplate(await load(join(args[0], file.name)));
      templates.push({ file: file.name, key, name, version, content_type });
    }
    return { templates };
  }
  if (!["render", "preview", "apply"].includes(command) || args.length < 3 || args.length > (command === "apply" ? 4 : 3)) {
    throw new Error(usage);
  }
  const [definition, inputs] = await Promise.all([load(args[0]), load(args[1])]);
  if (command === "render") return prepareTemplate(definition, inputs, args[2]);
  const workflow = createTemplateWorkflow({ cmsOrigin: process.env.CMS_BASE_URL ?? "http://127.0.0.1:4200", bearer: process.env.CMS_API_TOKEN });
  return workflow({ definition, inputs, slug: args[2], apply: command === "apply", expectedSignature: args[3] });
}

try {
  const output = await run();
  process.stdout.write((typeof output === "string" ? output : JSON.stringify(output, null, 2)) + "\n");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
