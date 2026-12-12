import assert from "node:assert/strict";
import { execFile as launch, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { cmsClient } from "./installer.mjs";

export const repository = fileURLToPath(new URL("../../", import.meta.url));

export async function fixtureCms(t, overrides = {}) {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const scratch = await mkdtemp(join(tmpdir(), "cms-blueprint-test-"));
  const token = "blueprint-local-fixture-token-4952";
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, CMS_API_HOST: "127.0.0.1", CMS_API_PORT: String(port), CMS_SITE_URL: base,
    CMS_API_TOKEN: token, CMS_DB_PATH: join(scratch, "cms.db"), CMS_MAX_BODY_BYTES: "12000000",
    CMS_MEDIA_INBOX_DIR: join(scratch, "media-inbox"), CMS_MEDIA_STORE_DIR: join(scratch, "media"),
    CMS_EXTENSION_INBOX_DIR: join(scratch, "extension-inbox"), CMS_EXTENSION_STORE_DIR: join(scratch, "extensions"),
    CMS_RATE_MAX_REQUESTS: "1200", CMS_STRUCTURED_LOGS: "false", ...overrides,
  };
  const runtime = spawn(process.env.KUJO_BIN ?? "kujo", ["run", "--interpreter", "backend/runtime/main.kujo"], {
    env, cwd: repository, stdio: ["ignore", "ignore", "inherit"],
  });
  let launchError;
  runtime.once("error", error => { launchError = error; });
  t.after(async () => {
    if (runtime.pid && runtime.exitCode === null && runtime.signalCode === null) {
      const stopped = new Promise(resolve => runtime.once("exit", resolve));
      runtime.kill("SIGTERM");
      await stopped;
    }
    await rm(scratch, { recursive: true, force: true });
  });
  const startupDeadline = performance.now() + 20_000;
  while (performance.now() < startupDeadline) {
    if (launchError) throw new Error("Could not start Kujo for the CMS blueprint fixture", { cause: launchError });
    if (runtime.exitCode !== null || runtime.signalCode !== null) throw new Error("CMS exited before blueprint test");
    const remaining = Math.max(1, Math.ceil(startupDeadline - performance.now()));
    const ready = await fetch(base + "/health", { signal: AbortSignal.timeout(Math.min(500, remaining)) })
      .then(async response => {
        await response.body?.cancel();
        return response.ok;
      }).catch(() => false);
    if (ready) {
      return { base, scratch, request: cmsClient(base, token), env: { CMS_BASE_URL: base, CMS_API_TOKEN: token } };
    }
    await delay(150);
  }
  throw new Error("CMS did not become healthy within 20 seconds");
}

const exec = promisify(launch);

export async function listen(t, server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

export async function install(env, key, folder, kind) {
  const dist = join(repository, "ecosystem", "packages", folder, "dist");
  const record = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
  assert.equal(record.key, key);
  const output = await exec("bash", ["scripts/cms-extensions.sh", kind + ":install-zip", join(dist, record.artifact)], {
    cwd: repository, env: { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: record.sha256 },
  });
  const result = JSON.parse(output.stdout).data;
  assert.equal(result.extension.status, "inactive");
  assert.equal(result.manifest.key, key);
  assert.equal(result.package.sha256, record.sha256);
  return result;
}

export async function patch(base, env, path, payload) {
  const response = await fetch(base + path, {
    method: "PATCH", headers: { Authorization: `Bearer ${env.CMS_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(response.status, 200, await response.text());
}
