import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
  t.after(async () => {
    if (runtime.exitCode === null && runtime.signalCode === null) {
      const stopped = new Promise(resolve => runtime.once("exit", resolve));
      runtime.kill("SIGTERM");
      await stopped;
    }
    await rm(scratch, { recursive: true, force: true });
  });
  for (let i = 0; i < 80; i += 1) {
    if (runtime.exitCode !== null) throw new Error("CMS exited before blueprint test");
    const response = await fetch(base + "/health", { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (response?.ok) {
      await response.body.cancel();
      return { base, request: cmsClient(base, token), env: { CMS_BASE_URL: base, CMS_API_TOKEN: token } };
    }
    await delay(150);
  }
  throw new Error("CMS did not become healthy");
}
