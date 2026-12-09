#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dockerEngine } from "./engine.mjs";

const digestPattern = /^[a-f0-9]{64}$/;
const stateDefaults = { active: null, previous: null, preview: null, retired: null };
const releaseTool = fileURLToPath(new URL("../scripts/package-release.mjs", import.meta.url));
const extractTool = fileURLToPath(new URL("./extract.py", import.meta.url));
const headersToCopy = [
  "content-type", "content-security-policy", "referrer-policy", "permissions-policy",
  "x-frame-options", "etag", "last-modified", "retry-after",
];
const maxArchive = 16 * 1024 * 1024;

async function json(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function publicOrigin(value) {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use an HTTP(S) origin without credentials, a path or query.");
  }
  return url.origin;
}

export function validateConfig(input, baseDirectory) {
  const allowed = ["site", "state_dir", "network", "image", "cms_url", "site_url", "port", "preflight_text"];
  if (!input || Object.keys(input).some((key) => !allowed.includes(key)) ||
      typeof input.site !== "string" || !/^[a-z0-9][a-z0-9-]{0,38}$/.test(input.site) ||
      typeof input.state_dir !== "string" || !input.state_dir.trim() ||
      typeof input.image !== "string" || !/^sha256:[a-f0-9]{64}$/.test(input.image) ||
      typeof input.network !== "string" || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(input.network) ||
      !Number.isInteger(input.port) || input.port < 1024 || input.port > 65535 ||
      typeof input.preflight_text !== "string" || !input.preflight_text.trim() || input.preflight_text.length > 200) {
    throw new Error("Invalid deployment configuration.");
  }
  return {
    ...input,
    state_dir: resolve(baseDirectory, input.state_dir),
    cms_url: publicOrigin(input.cms_url),
    site_url: publicOrigin(input.site_url),
  };
}

async function captureResponse(response, maximum) {
  if (!response.body) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) throw new Error("The preflight response exceeded its byte limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

async function waitForPreview(engine, id, text) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const origin = engine.origin(id);
      const response = await fetch(origin, { redirect: "manual", signal: AbortSignal.timeout(1000) });
      const page = await captureResponse(response, 2 * 1024 * 1024);
      if (response.ok && response.headers.get("content-type")?.startsWith("text/html") && page.includes(text)) return origin;
    } catch { /* an unsuccessful probe leaves the candidate unpromoted */ }
    await sleep(250);
  }
  throw new Error("The frontend did not render the expected published test content before the deadline.");
}

function runner(program, args) {
  try {
    return execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, maxBuffer: 1024 * 1024 });
  } catch (error) {
    throw new Error(String(error.stderr || error.message).trim().slice(0, 600));
  }
}

async function sourceDigest(directory) {
  const digest = createHash("sha256");
  async function walk(current, relative) {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const full = join(current, entry.name);
      const path = relative + entry.name;
      if (entry.isDirectory()) {
        digest.update(JSON.stringify(["directory", path]) + "\n");
        await walk(full, path + "/");
      } else {
        if (!entry.isFile()) throw new Error("Release contents changed to include a non-regular file.");
        const bytes = await readFile(full);
        digest.update(JSON.stringify(["file", path, bytes.length]) + "\n").update(bytes);
      }
    }
  }
  await walk(directory, "");
  return digest.digest("hex");
}

export async function createDeployment(config, engine = dockerEngine(config)) {
  const root = config.state_dir;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const permissions = await stat(root);
  if (permissions.uid !== process.getuid() || (permissions.mode & 0o077)) {
    throw new Error("Use a deployment state directory owned by this user with mode 0700.");
  }
  const statePath = join(root, "state.json");
  const lock = join(root, "mutation.lock");
  const releases = join(root, "releases");
  await mkdir(releases, { recursive: true });
  async function state() {
    const current = await json(statePath).catch((error) => {
      if (error.code === "ENOENT") return { ...stateDefaults, site: config.site };
      throw error;
    });
    if (current.site !== config.site) throw new Error("The state directory belongs to another deployment.");
    return { ...stateDefaults, ...current };
  }
  async function mutate(action) {
    try { await mkdir(lock, { mode: 0o700 }); }
    catch (error) {
      if (error.code === "EEXIST") throw new Error("A deployment operation already owns the state lock.");
      throw error;
    }
    try {
      await writeFile(join(lock, "pid"), String(process.pid), { flag: "wx", mode: 0o600 });
      return await action(await state());
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  async function record(next) {
    const pending = join(root, "pending-" + randomUUID());
    try {
      await writeFile(pending, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true });
      await rename(pending, statePath);
    } finally {
      await rm(pending, { force: true });
    }
  }
  async function release(digest) {
    if (!digestPattern.test(digest)) throw new Error("Specify the release's 64-character lowercase SHA-256.");
    const directory = join(releases, digest);
    const receipt = await json(join(directory, "build.json"));
    if (receipt.release.sha256 !== digest || receipt.image !== config.image ||
        receipt.schema !== "kujo.cms.theme-build/v1" || receipt.profile !== "journal") {
      throw new Error("The release lacks a matching receipt from this deployer's pinned builder.");
    }
    if (receipt.source_sha256 !== await sourceDigest(join(directory, "source"))) {
      throw new Error("Release source differs from its build receipt.");
    }
    return { directory, receipt };
  }

  return {
    state,
    async prepare(archive, detached) {
      return mutate(async () => {
        engine.check();
        const declared = await json(detached);
        if (declared.kind !== "theme" || declared.key !== "journal" || !digestPattern.test(declared.sha256)) {
          throw new Error("Only explicitly approved Journal theme releases are supported.");
        }
        const file = await stat(archive);
        if (!file.isFile() || !file.size || file.size > maxArchive) throw new Error("Theme archives must be 16 MiB or smaller.");
        const work = await mkdtemp(join(root, "build-"));
        try {
          const metadata = join(work, "release.json");
          const source = join(work, "source");
          // Preserve the publisher's artifact filename for release-tool identity checks.
          if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\.zip$/.test(declared.artifact)) {
            throw new Error("The release artifact requires a plain versioned ZIP filename.");
          }
          const named = join(work, declared.artifact);
          await copyFile(archive, named);
          await writeFile(metadata, JSON.stringify(declared), { flag: "wx", mode: 0o600 });
          const pinned = JSON.parse(runner(process.execPath, [releaseTool, "verify", named, metadata]));
          const existing = await release(pinned.sha256).catch((error) => {
            if (error.code === "ENOENT") return null;
            throw error;
          });
          if (existing) return existing.receipt;
          await mkdir(source, { mode: 0o755 });
          runner("python3", [extractTool, named, source]);
          const manifest = await json(join(source, "kujo-theme.json"));
          const lockfile = await json(join(source, "package-lock.json"));
          if (manifest.entrypoints?.web !== "server.mjs" || lockfile.lockfileVersion !== 3 ||
              Object.keys(lockfile.packages ?? {}).length !== 1 || !Object.hasOwn(lockfile.packages, "")) {
            throw new Error("The theme needs the approved Journal entrypoint and zero-dependency lockfile.");
          }
          await engine.build(source, `kujo-build-${randomUUID()}`);
          const receipt = {
            schema: "kujo.cms.theme-build/v1", profile: "journal", image: config.image,
            release: pinned, source_sha256: await sourceDigest(source), built_at: new Date().toISOString(),
          };
          await writeFile(join(work, "build.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
          await rename(work, join(releases, pinned.sha256));
          return receipt;
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      });
    },

    async preview(digest) {
      return mutate(async (current) => {
        if (current.preview) throw new Error("Discard or promote the existing preview first.");
        if (current.retired) throw new Error("Run prune to remove the retired runtime before opening a new preview.");
        if (current.active?.digest === digest || current.previous?.digest === digest) {
          throw new Error("The digest already has an active or retained rollback runtime.");
        }
        const candidate = await release(digest);
        engine.check();
        const id = await engine.start(join(candidate.directory, "source"), `kujo-theme-${randomUUID()}`);
        try {
          const origin = await waitForPreview(engine, id, config.preflight_text);
          const preview = { id, digest, verified_at: new Date().toISOString() };
          await record({ ...current, preview });
          return { ...preview, origin };
        } catch (error) {
          try { engine.remove(id); } catch { /* the original failure remains the primary diagnosis */ }
          throw error;
        }
      });
    },

    async discard() {
      return mutate(async (current) => {
        if (!current.preview) throw new Error("No preview is recorded.");
        engine.remove(current.preview.id);
        await record({ ...current, preview: null });
        return { discarded: current.preview.digest };
      });
    },

    async promote(digest) {
      return mutate(async (current) => {
        if (current.active?.digest === digest) return current;
        if (current.preview?.digest !== digest) throw new Error("Promote requires the exact preview digest.");
        await release(digest);
        await waitForPreview(engine, current.preview.id, config.preflight_text);
        const next = { ...current, active: current.preview, previous: current.active, preview: null, retired: current.previous };
        await record(next);
        return next;
      });
    },

    async rollback(digest) {
      return mutate(async (current) => {
        if (current.active?.digest === digest) return current;
        if (current.previous?.digest !== digest) throw new Error("Rollback requires the exact previous release digest.");
        await release(digest);
        await waitForPreview(engine, current.previous.id, config.preflight_text);
        const next = { ...current, active: current.previous, previous: current.active };
        await record(next);
        return next;
      });
    },

    async prune() {
      return mutate(async (current) => {
        if (!current.retired) return { pruned: null };
        engine.remove(current.retired.id);
        await record({ ...current, retired: null });
        return { pruned: current.retired.digest };
      });
    },

    gateway() {
      let cachedBinding = null;
      return createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Cache-Control", "no-store");
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
          return;
        }
        if (!request.url?.startsWith("/") || request.url.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(request.url) || request.url.length > 4096) {
          response.writeHead(400).end("Invalid request path");
          return;
        }
        try {
          const { active } = await state();
          if (!active) throw new Error("No promoted deployment.");
          const now = Date.now();
          if (cachedBinding?.id !== active.id || cachedBinding.until <= now) {
            cachedBinding = { id: active.id, origin: engine.origin(active.id), until: now + 1000 };
          }
          const origin = cachedBinding.origin;
          const url = new URL(request.url, origin);
          if (url.origin !== origin) throw new Error("Invalid upstream request.");
          const upstream = await fetch(url, { method: request.method, redirect: "manual", signal: AbortSignal.timeout(10_000) });
          for (const header of headersToCopy) {
            const value = upstream.headers.get(header);
            if (value !== null) response.setHeader(header, value);
          }
          response.writeHead(upstream.status);
          if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), response);
          else response.end();
        } catch {
          if (response.headersSent) response.destroy();
          else response.writeHead(503, { "Cache-Control": "no-store" }).end("Theme deployment unavailable");
        }
      });
    },
  };
}

const scriptPath = fileURLToPath(import.meta.url);
if (scriptPath === process.argv[1]) {
  const [configuration, action, ...args] = process.argv.slice(2);
  try {
    const count = { prepare: 2, preview: 1, promote: 1, rollback: 1, discard: 0, prune: 0, status: 0, serve: 0 }[action];
    if (!configuration || count === undefined || count !== args.length) {
      throw new Error("Usage: deploy.mjs CONFIG {prepare ZIP RECEIPT|preview DIGEST|promote DIGEST|rollback DIGEST|discard|prune|status|serve}");
    }
    const config = validateConfig(await json(resolve(configuration)), dirname(resolve(configuration)));
    const deploy = await createDeployment(config);
    if (action === "serve") {
      deploy.gateway().listen(config.port, "127.0.0.1", () => console.log(`Deployment gateway listening on 127.0.0.1:${config.port}`));
    } else {
      console.log(JSON.stringify(await deploy[action === "status" ? "state" : action](...args), null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
