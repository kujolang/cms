import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { fetchJson, origin } from "./http.mjs";

const [command, first, second] = process.argv.slice(2);
const usage = "Usage: npm run --silent cli -- status | campaigns [segment] [state] | subscribers [segment] [offset] | " +
  "draft <campaign.json> | preview <campaign-id> | schedule <campaign-id> <ISO-time> | report <campaign-id> | work";

async function readFile(path) {
  if (!path) throw new Error(usage);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Input must be a regular file.");
    const contents = Buffer.alloc(32_769);
    let size = 0;
    while (size < contents.length) {
      const { bytesRead } = await file.read({ buffer: contents, offset: size, length: contents.length - size });
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size === contents.length) throw new Error("Campaign exceeds 32 KiB.");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contents.subarray(0, size)));
  } finally { await file.close(); }
}

async function run() {
  if (!command || command === "--help") return process.stdout.write(usage + "\n");
  const base = origin(process.env.NEWSLETTER_URL ?? "http://127.0.0.1:4325");
  const token = process.env.NEWSLETTER_ADMIN_BEARER;
  if (!token) throw new Error("NEWSLETTER_ADMIN_BEARER is required.");
  const campaign = (id) => {
    if (!/^[a-f0-9-]{36}$/u.test(id ?? "")) throw new Error("Expected a campaign ID.");
    return "/v1/campaigns/" + id;
  };
  let path;
  let body;
  switch (command) {
    case "status": path = "/v1/status"; break;
    case "subscribers": path = "/v1/subscribers?" + new URLSearchParams({ segment: first ?? "all", offset: second ?? "0" }); break;
    case "campaigns": path = "/v1/campaigns?" + new URLSearchParams({
      ...(first && { segment: first }), ...(second && { state: second }),
    }); break;
    case "draft": path = "/v1/campaigns"; body = await readFile(first); break;
    case "preview": path = campaign(first) + "/preview"; break;
    case "schedule": path = campaign(first) + "/schedule"; body = { at: second }; break;
    case "report": path = campaign(first); break;
    case "work": path = "/v1/work"; body = {}; break;
    default: throw new Error(usage);
  }
  const response = await fetchJson(base + path, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/json" } : {}) },
    signal: AbortSignal.timeout(command === "work" ? 90_000 : 8000), maxBytes: 512 * 1024 });
  if (response.status < 200 || response.status >= 300) throw new Error("Newsletter HTTP " + response.status + ".");
  process.stdout.write(JSON.stringify(response.data, null, 2) + "\n");
}

try { await run(); }
catch (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }
