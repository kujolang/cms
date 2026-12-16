// Optional offline provider for the disposable Editorial Assistant workflow.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { access, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { editorialProvider } from "../packages/ai-editorial-assistant/src/server.mjs";
const response_format = {
  type: "json_schema",
  json_schema: {
    name: "draft_review",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["proposal", "citations", "open_questions"],
      properties: {
        proposal: { type: "string", minLength: 10 },
        citations: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "quote"],
            properties: { id: { type: "integer" }, quote: { type: "string" } },
          },
        },
        open_questions: { type: "array", items: { type: "string" } },
      },
    },
  },
};

export async function localEditorial(t, scratch, onCall) {
  const root = process.env.OLLAMA_MODELS || join(homedir(), ".ollama/models");
  const manifest = JSON.parse(
    await readFile(
      join(root, "manifests/registry.ollama.ai/library/qwen3.5/4b"),
      "utf8",
    ),
  );
  const digest = manifest.layers.find(
    (item) => item.mediaType === "application/vnd.ollama.image.model",
  )?.digest;
  if (!/^sha256:[0-9a-f]{64}$/.test(digest))
    throw Error("Missing local Qwen 3.5 4B model");
  const file = join(root, "blobs", digest.replace(":", "-"));
  const binary =
    process.env.LLAMA_SERVER ||
    "/Applications/Ollama.app/Contents/Resources/llama-server";
  await Promise.all([access(binary), access(file)]);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const providerOrigin = "http://127.0.0.1:" + port;
  const apiKey = randomBytes(32).toString("hex"),
    keyfile = join(scratch, "local-model-key");
  await writeFile(keyfile, apiKey + "\n", { flag: "wx", mode: 0o600 });
  const model = "qwen3.5:4b";
  const child = spawn(
    binary,
    [
      "-m",
      file,
      "--alias",
      model,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "-c",
      "4096",
      "-np",
      "1",
      "-t",
      "5",
      "--no-webui",
      "--no-warmup",
      "--reasoning",
      "off",
      "--api-key-file",
      keyfile,
    ],
    { stdio: "ignore", env: { HOME: homedir(), PATH: process.env.PATH } },
  );
  const exit = new Promise((resolve) => {
    child.once("error", resolve);
    child.once("exit", resolve);
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
  });
  for (let attempt = 0; ; attempt++) {
    if (attempt > 160 || child.exitCode !== null || child.signalCode)
      throw Error("Local inference service did not start");
    const health = await fetch(providerOrigin + "/health", {
      redirect: "error",
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    await health?.body?.cancel();
    if (health?.ok) break;
    await wait(250);
  }
  return editorialProvider({
    providerOrigin,
    model,
    apiKey,
    fetcher: (url, options) => {
      if (url !== providerOrigin + "/v1/chat/completions")
        throw Error("Unexpected model endpoint");
      onCall();
      // The CPU model needs longer than the default remote timeout. Keep the
      // plugin's unchanged response validation and require typed JSON locally.
      return fetch(url, {
        ...options,
        signal: AbortSignal.timeout(120000),
        body: JSON.stringify({
          ...JSON.parse(options.body),
          response_format,
          temperature: 0,
          max_tokens: 400,
        }),
      });
    },
  });
}
