#!/usr/bin/env node
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const [kind, key, output, ...nameParts] = process.argv.slice(2);
if (!["theme", "plugin"].includes(kind) || !/^[a-z][a-z0-9_]{1,47}$/u.test(key ?? "") || !output) {
  console.error("Usage: node ecosystem/scripts/new-extension.mjs theme|plugin key NEW_DIRECTORY [Display Name]");
  process.exit(2);
}

const name = nameParts.join(" ") || key.replaceAll("_", " ");
if (name.trim().length < 2 || name.length > 80 || /[<>\x00-\x1f]/u.test(name)) {
  throw new Error("Use a plain extension name of 2 to 80 characters.");
}
const directory = resolve(output);
const staging = await mkdir(join(dirname(directory), "." + basename(directory) + "-" + crypto.randomUUID()), { recursive: true });
const manifestName = "kujo-" + kind + ".json";
const manifest = {
  schema: "kujo." + kind + "/v1",
  key, name, version: "0.1.0", license: "UNLICENSED", description: "Development starter for " + name + ".",
  author: { name: "Extension author" },
  compatibility: { cms: ">=1.2.1" },
  ...(kind === "theme" ? {
    entrypoints: { web: "server.mjs", preview: "server.mjs" },
    templates: { home: "server.mjs" },
    settings_schema: { type: "object", additionalProperties: false },
    defaults: {},
  } : {
    runtime: "connector", capabilities: [], events: [], abilities: [],
    connectors: [{ key, label: name, purpose: "Check local connector readiness.", mode: "plugin_runtime", approval_required: false }],
    settings_schema: { type: "object", properties: { service_url: { type: "string", format: "uri" } }, additionalProperties: false },
    defaults: {},
  }),
  distribution: {},
};
const packageJson = {
  name: key.replaceAll("_", "-"), private: true, version: manifest.version, type: "module",
  license: manifest.license,
  files: [manifestName, "README.md", "package.json", "package.py", "server.mjs", "server.test.mjs"],
  engines: { node: ">=22" },
  scripts: { start: "node server.mjs", dev: "node --watch server.mjs", build: "node --check server.mjs",
    test: "node --test", package: "python3 package.py" },
};
const htmlName = name.replaceAll("&", "&amp;");
const themeResponse = '<!doctype html><html lang="en"><meta charset="utf-8"><title>' + htmlName + '</title><main><h1>' + htmlName + '</h1></main></html>';
const server = `import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export function site() {
  return createServer((req, res) => {
    if (req.method !== "GET") return res.writeHead(405, { Allow: "GET" }).end();
    if (req.url === "/health") return res.writeHead(200, { "Content-Type": "application/json" }).end('{"ready":true}');
    ${kind === "theme" ? `if (req.url === "/") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(${JSON.stringify(themeResponse)});` : ""}
    res.writeHead(404).end();
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  site().listen(Number(process.env.EXTENSION_PORT || 4390), "127.0.0.1");
}
`;
const testSource = `import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { site } from "./server.mjs";
test("local extension readiness", async t => {
  const server = site().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  const health = await fetch(url + "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ready: true });
  assert.equal((await fetch(url + "/missing")).status, 404);
  ${kind === "theme" ? 'assert.equal((await fetch(url + "/")).status, 200);' : ""}
});
`;
const doc = `# ${name}

Run \`npm run dev\` for loopback development, \`npm test\` for the smoke test and
\`npm run package\` to produce a pinned distribution under \`dist/\`.
Set \`EXTENSION_PORT\` to change the local port. List new source files and
assets in the \`package.json\` files array. Set the appropriate license,
compatibility and capabilities in the manifest before distributing it.
`;

try {
  await Promise.all(Object.entries({
    [manifestName]: JSON.stringify(manifest, null, 2) + "\n",
    "package.json": JSON.stringify(packageJson, null, 2) + "\n",
    "server.mjs": server, "server.test.mjs": testSource, "README.md": doc, ".gitignore": "dist/\n",
    "package.py": await readFile(new URL("./starter-package.py", import.meta.url)),
  }).map(([file, data]) => writeFile(join(staging, file), data, { flag: "wx" })));
  // Reserve the visible destination before moving any generated file.
  await mkdir(directory);
  try { await rename(staging, directory); }
  catch (error) { await rmdir(directory).catch(() => {}); throw error; }
  console.log(directory);
} finally { await rm(staging, { recursive: true, force: true }); }
