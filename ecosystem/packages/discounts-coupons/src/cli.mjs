import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { fetchJson, origin } from "./http.mjs";

const [method, path, file] = process.argv.slice(2);
const help = "Usage: npm run --silent cli -- GET /v1/admin/coupons | POST /v1/preview payload.json | POST /v1/redeem payload.json\n" +
  "Environment: DISCOUNTS_URL (default loopback port 4334), CMS_SESSION_TOKEN, or DISCOUNTS_STATUS_BEARER for /v1/status.";
async function bodyFrom(path) {
  const stream = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await stream.stat()).isFile()) throw new Error("Request input must be a regular file.");
    const pieces = [];
    let size = 0;
    for await (const chunk of stream.createReadStream({ autoClose: false })) {
      size += chunk.length;
      if (size > 65_536) throw new Error("Request file exceeds 64 KiB.");
      pieces.push(chunk);
    }
    return JSON.stringify(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(pieces))));
  } finally { await stream.close(); }
}
try {
  if (!method || method === "--help") process.stdout.write(help + "\n");
  else {
    if (!["GET", "POST"].includes(method) || !/^\/v1\/(preview|redeem|admin|status)(?:[/?]|$)/u.test(path ?? "")) {
      throw new Error(help);
    }
    const token = path === "/v1/status" ? process.env.DISCOUNTS_STATUS_BEARER
      : ["/v1/preview", "/v1/redeem"].includes(path) ? process.env.DISCOUNTS_INTEGRATION_BEARER : process.env.CMS_SESSION_TOKEN;
    const publicRead = false;
    if (!token && !publicRead) throw new Error("A scoped CMS session or status bearer is required.");
    const base = origin(process.env.DISCOUNTS_URL ?? "http://127.0.0.1:4334");
    const url = new URL(path, base);
    const body = file ? await bodyFrom(file) : undefined;
    const reply = await fetchJson(url, { method, body, maxBytes: 4 * 1024 * 1024, headers: { ...(token && !publicRead ? { authorization: "Bearer " + token } : {}),
      ...(file ? { "content-type": "application/json" } : {}) } });
    if (reply.status < 200 || reply.status >= 300) throw new Error("Discounts HTTP " + reply.status + ".");
    process.stdout.write(JSON.stringify(reply.data, null, 2) + "\n");
  }
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
