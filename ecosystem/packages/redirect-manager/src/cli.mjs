import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { MAX_BODY_BYTES, MAX_EXPORT_BYTES } from "./rules.mjs";

const [command, value, flag] = process.argv.slice(2);
const help = `Usage: npm run --silent cli -- <command>

  health
  list [offset]
  preview <rules.csv> [--replace]
  import <rules.csv> [--replace]
  export
  remove <source>
  misses [offset]
  fingerprint <source>

Environment: REDIRECT_URL (default http://127.0.0.1:4318) and REDIRECT_ADMIN_BEARER.
`;

async function readCsv(path) {
  if (!path) throw new Error("Supply a CSV file.");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Input must be a regular file.");
    const target = Buffer.alloc(MAX_BODY_BYTES + 1);
    let size = 0;
    while (size < target.length) {
      const { bytesRead } = await file.read(target, size, target.length - size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > MAX_BODY_BYTES) throw new Error("The CSV exceeds 128 KiB.");
    return new TextDecoder("utf-8", { fatal: true }).decode(target.subarray(0, size));
  } finally {
    await file.close();
  }
}

async function readOutput(response, limit) {
  if (!response.body) return "";
  const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
  if ((!encoding || encoding === "identity") && Number(response.headers.get("content-length")) > limit) {
    void response.body.cancel().catch(() => {});
    throw new Error("Redirect Manager response exceeds its size limit.");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let output = "";
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("Redirect Manager response exceeds its size limit.");
    output += decoder.decode(chunk, { stream: true });
  }
  return output + decoder.decode();
}

async function run() {
  if (!command || command === "help" || command === "--help") return process.stdout.write(help);
  const base = new URL(process.env.REDIRECT_URL ?? "http://127.0.0.1:4318");
  if (
    base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))
  ) throw new Error("REDIRECT_URL must be an HTTPS origin or a loopback HTTP origin.");

  const bearer = process.env.REDIRECT_ADMIN_BEARER;
  if (command !== "health" && !bearer) throw new Error("REDIRECT_ADMIN_BEARER is required.");
  let path, body;
  switch (command) {
    case "health": path = "/health"; break;
    case "list": path = "/v1/rules?offset=" + encodeURIComponent(value ?? "0"); break;
    case "export": path = "/v1/rules.csv"; break;
    case "misses": path = "/v1/misses?offset=" + encodeURIComponent(value ?? "0"); break;
    case "preview":
    case "import":
      if (flag && flag !== "--replace") throw new Error("Unsupported import option.");
      path = "/v1/rules/import";
      body = { csv: await readCsv(value), dry_run: command === "preview", replace: flag === "--replace" };
      break;
    case "remove":
    case "fingerprint":
      if (!value) throw new Error("Supply a source path.");
      path = command === "remove" ? "/v1/rules/remove" : "/v1/misses/fingerprint";
      body = { source: value };
      break;
    default: throw new Error(help);
  }

  const headers = {};
  if (bearer && command !== "health") headers.authorization = "Bearer " + bearer;
  if (body) headers["content-type"] = "application/json";
  const response = await fetch(new URL(path, base), {
    headers,
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  const output = await readOutput(response, command === "export" && response.ok ? MAX_EXPORT_BYTES : 2 * MAX_BODY_BYTES);
  if (!response.ok) throw new Error("Redirect Manager HTTP " + response.status + "\n" + output);
  process.stdout.write(output + (command === "export" ? "" : "\n"));
}

try {
  await run();
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
