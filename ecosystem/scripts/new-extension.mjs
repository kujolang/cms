#!/usr/bin/env node
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const [profile, key, output, ...nameParts] = process.argv.slice(2);
const profiles = new Map([
  ["theme", ["theme"]], ["content-theme", ["theme"]], ["commerce-theme", ["theme"]],
  ["plugin", ["plugin", "connector"]], ["browser-plugin", ["plugin", "browser"]],
  ["webhook-plugin", ["plugin", "webhook"]], ["hybrid-plugin", ["plugin", "hybrid"]],
  ["agent-plugin", ["plugin", "connector"]],
]);
const selection = profiles.get(profile);
if (!selection || !/^[a-z][a-z0-9_]{1,47}$/u.test(key ?? "") || !output) {
  console.error("Usage: node ecosystem/scripts/new-extension.mjs PROFILE key NEW_DIRECTORY [Display Name]");
  console.error("Profiles: " + [...profiles.keys()].join(", "));
  process.exit(2);
}

const [kind, runtime] = selection;
const specialized = !["theme", "plugin"].includes(profile);
const browser = runtime === "browser" || runtime === "hybrid";
const connector = runtime === "connector" || runtime === "hybrid";
const abilities = profile === "agent-plugin" ? [{
  name: key + ".status", description: "Read the starter runtime readiness.",
  method: "GET", path: "/v1/status", permission: "admin.plugins",
  input_schema: { type: "object", additionalProperties: false },
  output_schema: { type: "object", properties: { ready: { type: "boolean" } }, required: ["ready"], additionalProperties: false },
}] : [];
const sourceFiles = ["server.mjs", ...(specialized ? ["feature.mjs"] : []), ...(browser ? ["browser.mjs"] : [])];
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
    templates: { home: "server.mjs", ...(specialized && { single: "feature.mjs" }) },
    ...(specialized && { content_types: [profile === "commerce-theme" ? "product" : "article"] }),
    settings_schema: { type: "object", additionalProperties: false },
    defaults: {},
  } : {
    runtime, capabilities: browser ? ["browser.preview"] : [],
    events: runtime === "webhook" ? ["entry.published"] : [], abilities,
    connectors: connector ? [{ key, label: name, purpose: "Check local connector readiness.", mode: "plugin_runtime", approval_required: false }] : [],
    settings_schema: { type: "object", properties: connector ? { service_url: { type: "string", format: "uri" } } : {}, additionalProperties: false },
    defaults: {},
  }),
  distribution: {},
};
const packageJson = {
  name: key.replaceAll("_", "-"), private: true, version: manifest.version, type: "module",
  license: manifest.license,
  files: [manifestName, "README.md", "package.json", "package.py", "server.test.mjs", ...(specialized ? ["feature.test.mjs"] : []), ...sourceFiles],
  kujoStarter: profile,
  engines: { node: ">=22" },
  scripts: { start: "node server.mjs", dev: "node --watch server.mjs", build: sourceFiles.map(file => "node --check " + file).join(" && "),
    test: "node --test", package: "python3 package.py" },
};
const htmlName = name.replaceAll("&", "&amp;");
const themeResponse = '<!doctype html><html lang="en"><meta charset="utf-8"><title>' + htmlName + '</title><main><h1>' + htmlName + '</h1></main></html>';
const server = `import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
${specialized ? 'import { createFeature } from "./feature.mjs";' : ""}

export function site(env = process.env) {
  const json = (res, status, value) => res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(value));
  ${specialized ? `const html = (res, title, markup) => {
    const safeTitle = String(title).replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" })
      .end('<!doctype html><html lang="en"><meta charset="utf-8"><title>' + safeTitle + '</title><main>' + markup + '</main></html>');
  };
  const feature = createFeature({ name: ${JSON.stringify(name)}, profile: ${JSON.stringify(profile)}, env, html, json });` : ""}
  return createServer({ requestTimeout: 6000, headersTimeout: 3000 }, async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/health") {
        ${kind === "plugin" ? `if (/^[a-f0-9]{64}$/.test(env.EXTENSION_ARCHIVE_SHA256 ?? "")) {
          return json(res, 200, { ready: true, plugin_key: ${JSON.stringify(key)}, archive_sha256: env.EXTENSION_ARCHIVE_SHA256 });
        }` : ""}
        return json(res, 200, { ready: true });
      }
      ${specialized ? "if (await feature(req, res, url)) return;" : ""}
      if (req.method !== "GET") return res.writeHead(405, { Allow: "GET" }).end();
      ${kind === "theme" && !specialized ? `if (url.pathname === "/") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(${JSON.stringify(themeResponse)});` : ""}
      res.writeHead(404).end();
    } catch {
      if (res.headersSent) res.end();
      else json(res, 503, { error: "Starter runtime unavailable." });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = site().listen(Number(process.env.EXTENSION_PORT || 4390), "127.0.0.1", () => {
    console.log("EXTENSION_READY=http://127.0.0.1:" + server.address().port);
  });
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
const instructions = {
  "content-theme": "Open /articles to search published articles. Set EXTENSION_CMS_URL to connect a CMS; a local demo article is available on its own.",
  "commerce-theme": "Open /shop to browse products and variants with integer minor-unit prices. Set EXTENSION_CMS_URL to read published product entries with commerce metadata. Add a commerce checkout integration separately.",
  "browser-plugin": "Open / to try the accessible browser module. An opted-in theme can import browser.mjs and call mount on its own markup.",
  "webhook-plugin": "Set EXTENSION_HOOK_SECRET. Register entry.published at POST /v1/plugins/:id/hooks with hook_name, an approved handler_url ending in /webhooks/cms, and the matching shared_secret. The example admits signed deliveries and keeps a bounded in-process replay cache.",
  "hybrid-plugin": "Open / to try the browser module. The server also provides a private readiness projection at /v1/status using EXTENSION_RUNTIME_BEARER.",
  "agent-plugin": "Set EXTENSION_RUNTIME_BEARER on the runtime and the corresponding CMS_PLUGIN_<KEY>_BEARER on CMS. Its registered read-only status Ability requires admin.plugins.",
};
const doc = `# ${name}

Run \`npm run dev\` for loopback development, \`npm test\` for the smoke test and
\`npm run package\` to produce a pinned distribution under \`dist/\`.
Set \`EXTENSION_PORT\` to change the local port. List new source files and
assets in the \`package.json\` files array. Set the appropriate license,
compatibility and capabilities in the manifest before distributing it.

${instructions[profile] ?? ""}
`;

try {
  await Promise.all(Object.entries({
    [manifestName]: JSON.stringify(manifest, null, 2) + "\n",
    "package.json": JSON.stringify(packageJson, null, 2) + "\n",
    "server.mjs": server, "server.test.mjs": testSource, "README.md": doc, ".gitignore": "dist/\n",
    ...(specialized && {
      "feature.mjs": await readFile(new URL("./starter-templates/" + kind + ".mjs", import.meta.url)),
      "feature.test.mjs": await readFile(new URL("./starter-templates/feature-test.template.mjs", import.meta.url)),
    }),
    ...(browser && { "browser.mjs": await readFile(new URL("./starter-templates/browser.mjs", import.meta.url)) }),
    "package.py": await readFile(new URL("./starter-package.py", import.meta.url)),
  }).map(([file, data]) => writeFile(join(staging, file), data, { flag: "wx" })));
  // Reserve the visible destination before moving any generated file.
  await mkdir(directory);
  try { await rename(staging, directory); }
  catch (error) { await rmdir(directory).catch(() => {}); throw error; }
  console.log(directory);
} finally { await rm(staging, { recursive: true, force: true }); }
