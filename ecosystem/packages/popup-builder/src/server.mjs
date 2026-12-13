import { createServer } from "node:http";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { previewPromotions, validatePromotions } from "./config.mjs";

const route = "/popup/v1/promotions";
const limit = 4 * 1024 * 1024;
const configLimit = 64 * 1024;
const paths = {
  "/popup/client.mjs": ["client.mjs", "text/javascript; charset=utf-8"],
  "/popup/config.mjs": ["config.mjs", "text/javascript; charset=utf-8"],
  "/popup/style.css": ["style.css", "text/css; charset=utf-8"],
};

async function loadConfig(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > configLimit) throw new Error("Set a regular configuration file up to 64 KiB");
    const bytes = Buffer.alloc(configLimit + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > configLimit) throw new Error("Set a configuration up to 64 KiB");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
  } finally { await file.close(); }
}
function origin(value) {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error("Configure a CMS HTTP(S) origin");
  return parsed.origin;
}
async function readBounded(response) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0, content = "";
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > limit) throw new Error("CMS catalog is too large");
    content += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(content + decoder.decode());
}
function send(request, response, status, value, contentType) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    "Content-Type": contentType || "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(status === 405 ? { Allow: "GET, HEAD" } : {}),
  });
  response.end(request.method === "HEAD" ? undefined : body);
}
export async function createPopupServer({ cmsOrigin, config = [], fetcher = fetch } = {}) {
  const cms = origin(cmsOrigin);
  const configured = validatePromotions(config);
  const assets = new Map(await Promise.all(Object.entries(paths).map(async ([path, [name, media]]) => (
    [path, [await readFile(new URL(name, import.meta.url)), media]]
  ))));
  return createServer({ requestTimeout: 8000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    const path = request.url;
    if (path !== route && !assets.has(path)) return send(request, response, 404, { error: "Not found" });
    if (!["GET", "HEAD"].includes(request.method)) return send(request, response, 405, { error: "Method not allowed" });
    if (path !== route) return send(request, response, 200, ...assets.get(path));
    try {
      const result = await fetcher(cms + "/v1/extensions/catalog", {
        redirect: "error", credentials: "omit", signal: AbortSignal.timeout(3500), headers: { Accept: "application/json" },
      });
      if (!result.ok || !result.body) {
        void result.body?.cancel().catch(() => {});
        throw new Error("CMS catalog unavailable");
      }
      const { ok, data } = await readBounded(result);
      if (ok !== true || !Array.isArray(data?.plugins)) throw new Error("Invalid CMS catalog");
      const enabled = data.plugins.some((plugin) => plugin?.status === "active" && plugin.manifest?.key === "popup-builder");
      return send(request, response, 200, enabled ? configured : []);
    } catch {
      return send(request, response, 503, { error: "Promotion availability could not be verified" });
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === "--preview") {
    const [, , , file, pathname, instant, ...extra] = process.argv;
    if (!file || !pathname || !instant || extra.length > 1 || (extra.length === 1 && extra[0] !== "--explain")) {
      throw new Error("Use preview CONFIG.json PATH UTC_INSTANT [--explain]");
    }
    console.log(JSON.stringify(previewPromotions(await loadConfig(file), pathname, instant, { explain: extra.length === 1 })));
  } else {
    const file = process.env.POPUP_CONFIG;
    const port = Number(process.env.POPUP_PORT || 4316);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid POPUP_PORT");
    const server = await createPopupServer({ cmsOrigin: process.env.CMS_ORIGIN, config: file ? await loadConfig(file) : [] });
    server.listen(port, process.env.POPUP_HOST || "127.0.0.1", () => console.log("Popup Builder listening on port " + port));
  }
}
