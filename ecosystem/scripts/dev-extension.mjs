#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { cmsClient } from "../blueprints/installer.mjs";
import { demoArticle, demoProduct } from "./starter-templates/theme.mjs";

const [directory, checkMode, ...unexpected] = process.argv.slice(2);
if (!directory || (checkMode && checkMode !== "--check") || unexpected.length) {
  console.error("Usage: node ecosystem/scripts/dev-extension.mjs STARTER_DIRECTORY [--check]");
  process.exit(2);
}
const packageRoot = resolve(directory);
const repository = fileURLToPath(new URL("../../", import.meta.url));
const cmd = promisify(execFile);
const readJson = async file => JSON.parse(await readFile(file, "utf8"));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

const children = [];
const scratch = await mkdtemp(join(tmpdir(), "kujo-cms-extension-dev-"));
let interrupt;
const stopped = new Promise(resolve => { interrupt = resolve; });
const controller = new AbortController();
const stop = () => { controller.abort(); interrupt(); };
const start = (binary, args, cwd, env) => {
  const process = spawn(binary, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const child = { process, exit: once(process, "exit"), output: "" };
  child.exit.catch(() => {});
  children.push(child);
  for (const stream of [process.stdout, process.stderr]) stream.on("data", chunk => {
    child.output = (child.output + chunk.toString()).slice(-8192);
  });
  return child;
};

async function until(child, check) {
  for (let i = 0; i < 100; i += 1) {
    controller.signal.throwIfAborted();
    if (child.process.exitCode !== null || child.process.signalCode !== null) throw new Error(child.output || "Development process exited.");
    const value = await Promise.race([check(), child.exit.then(() => { throw new Error(child.output || "Development process exited."); })]);
    if (value) return value;
    await delay(100, undefined, { signal: controller.signal });
  }
  throw new Error("Development process did not become ready.\n" + child.output);
}

const inherited = Object.fromEntries(["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR", "TMP", "TEMP"]
  .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const runLocal = async (binary, args) => await cmd(binary, args, {
  cwd: packageRoot, env: inherited, timeout: 45_000, signal: controller.signal,
});
async function seed(request, profile) {
  const commerce = profile === "commerce-theme";
  const type = commerce ? "product" : "article";
  const label = commerce ? "Product" : "Article";
  const demo = commerce ? demoProduct : demoArticle;
  const models = await request("/v1/content-types");
  if (!models.items.some(item => item.type_key === type)) {
    await request("/v1/content-types", { payload: { type_key: type, label: label + "s", singular_label: label } });
  }
  await request("/v1/entries", { payload: {
    content_type_key: type, slug: demo.slug, title: demo.title, excerpt: demo.excerpt, body: demo.excerpt,
    status: "published", ...(commerce && { meta: { commerce: demo.commerce } }),
  } });
}

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, stop);
try {
  const packageConfig = await readJson(join(packageRoot, "package.json"));
  const profile = packageConfig.kujoStarter;
  const kinds = { theme: "theme", "content-theme": "theme", "commerce-theme": "theme", plugin: "plugin",
    "browser-plugin": "plugin", "webhook-plugin": "plugin", "hybrid-plugin": "plugin", "agent-plugin": "plugin" };
  if (!Object.hasOwn(kinds, profile)) throw new Error("This command expects a starter made by new-extension.mjs.");
  const kind = kinds[profile];
  const manifest = await readJson(join(packageRoot, "kujo-" + kind + ".json"));
  if (!/^[a-z][a-z0-9_]{1,47}$/u.test(manifest.key ?? "")) throw new Error("Invalid starter identity.");
  await runLocal("npm", ["run", "build"]);
  await runLocal(process.execPath, ["--test"]);
  await runLocal("python3", ["package.py"]);
  const release = await readJson(join(packageRoot, "dist", "release.json"));
  if (release.key !== manifest.key || release.kind !== kind || release.version !== manifest.version ||
      !/^[a-z0-9.-]+\.zip$/u.test(release.artifact)) throw new Error("Invalid release receipt.");
  const archivePath = join(packageRoot, "dist", release.artifact);
  const archiveInfo = await stat(archivePath);
  if (!archiveInfo.isFile() || archiveInfo.size < 1 || archiveInfo.size > 16 * 1024 * 1024) {
    throw new Error("The starter ZIP exceeds the CMS package limit.");
  }
  const archive = await readFile(archivePath);
  if (archive.length !== release.size_bytes || digest(archive) !== release.sha256) throw new Error("The ZIP does not match its receipt.");
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const token = "Fixture_" + randomBytes(32).toString("hex");
  const runtimeBearer = randomBytes(32).toString("hex");
  const config = {
    ...inherited, CMS_API_HOST: "127.0.0.1", CMS_API_PORT: String(port), CMS_SITE_URL: base,
    CMS_API_TOKEN: token, CMS_ENV: "development", CMS_ALLOW_BOOTSTRAP_TOKEN: "true",
    CMS_DB_PATH: join(scratch, "cms.db"), CMS_MAX_BODY_BYTES: "24000000",
    CMS_MEDIA_INBOX_DIR: join(scratch, "media-inbox"), CMS_MEDIA_STORE_DIR: join(scratch, "media"),
    CMS_EXTENSION_INBOX_DIR: join(scratch, "extension-inbox"), CMS_EXTENSION_STORE_DIR: join(scratch, "extensions"),
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true", CMS_STRUCTURED_LOGS: "false",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true", CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,172.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    ["CMS_PLUGIN_" + manifest.key.toUpperCase() + "_BEARER"]: runtimeBearer,
  };
  const cms = start(process.env.KUJO_BIN ?? "kujo", ["run", "--interpreter", "backend/runtime/main.kujo"], repository, config);
  await until(cms, async () => {
    const res = await fetch(base + "/health", { signal: AbortSignal.timeout(500) }).catch(() => null);
    await res?.body?.cancel();
    return res?.ok;
  });
  const request = cmsClient(base, token);
  await request("/v1/" + kind + "s/validate", { payload: manifest });
  const installed = await request("/v1/extensions/packages/upload", { payload: {
    data_base64: archive.toString("base64"), expected_kind: kind, expected_sha256: release.sha256,
  } });
  if (installed.manifest.key !== manifest.key || installed.package.sha256 !== release.sha256 || installed.extension.status !== "inactive") {
    throw new Error("Unexpected CMS installation receipt.");
  }
  await seed(request, profile);

  const installedDirectory = installed.storage?.install_root;
  if (typeof installedDirectory !== "string" || !/^package-[a-f0-9]{32}$/u.test(installedDirectory.split("/").at(-1)) ||
      resolve(installedDirectory, "..") !== join(scratch, "extensions")) {
    throw new Error("The verified package was not extracted inside the disposable instance.");
  }
  const runtime = start(process.execPath, ["server.mjs"], installedDirectory, {
    ...inherited, EXTENSION_PORT: "0", EXTENSION_CMS_URL: base, EXTENSION_RUNTIME_BEARER: runtimeBearer,
    EXTENSION_ARCHIVE_SHA256: release.sha256,
  });
  const preview = await until(runtime, async () => /EXTENSION_READY=(http:\/\/127\.0\.0\.1:\d+)\n/u.exec(runtime.output)?.[1]);
  const health = await fetch(preview + "/health", { signal: AbortSignal.timeout(2000) });
  const readiness = await health.json();
  if (!health.ok || readiness.ready !== true || (kind === "plugin" &&
      (readiness.plugin_key !== manifest.key || readiness.archive_sha256 !== release.sha256))) {
    throw new Error("The exact starter preview is unavailable.");
  }
  if (profile === "content-theme" || profile === "commerce-theme") {
    const commerce = profile === "commerce-theme";
    const route = commerce ? "/shop/" + demoProduct.slug : "/articles/" + demoArticle.slug;
    const item = await fetch(preview + route, { signal: AbortSignal.timeout(4000) });
    if (!item.ok || !(await item.text()).includes(commerce ? demoProduct.title : demoArticle.title)) {
      throw new Error("The preview could not read the seeded CMS fixture.");
    }
  }
  if (manifest.connectors?.length) {
    const registered = (await request("/v1/plugins")).items.find(item => item.id === installed.extension.id);
    const config = JSON.parse(registered?.config_json ?? "null");
    if (config?.package?.sha256 !== release.sha256 || !config.storage?.install_root) {
      throw new Error("The registered connector does not retain the verified ZIP.");
    }
    const activated = await fetch(base + "/v1/plugins/" + registered.id, {
      method: "PATCH", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "active", config: {
        ...config, settings: { ...config.settings, service_url: preview },
      } }),
    });
    const result = await activated.json();
    if (!activated.ok || result.data?.status !== "active") throw new Error("Unable to activate the verified connector.");
  }
  if (profile === "agent-plugin") {
    const namespace = "plugin-" + manifest.key;
    const ability = manifest.key + "-status";
    const result = await request(`/v1/abilities/${namespace}/${ability}/run`, { payload: { input: {} } });
    if (result.result?.ready !== true) throw new Error("The native CMS Ability could not read connector readiness.");
  }

  const credentials = join(scratch, "cms-token");
  await writeFile(credentials, token + "\n", { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ cms: base, preview, database: config.CMS_DB_PATH, token_file: credentials, package: release.artifact }));
  if (!checkMode) {
    await Promise.race([stopped, cms.exit, runtime.exit]);
    if (!controller.signal.aborted) throw new Error("A development process stopped unexpectedly.");
  }
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  for (const child of children) child.process.kill("SIGTERM");
  await Promise.race([Promise.allSettled(children.map(child => child.exit)), delay(2000, undefined, { ref: false })]);
  for (const child of children) if (child.process.exitCode === null && child.process.signalCode === null) child.process.kill("SIGKILL");
  await Promise.allSettled(children.map(child => child.exit));
  await rm(scratch, { force: true, recursive: true });
  for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, stop);
}
