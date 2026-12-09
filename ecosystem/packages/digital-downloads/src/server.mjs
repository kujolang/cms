import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const key = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const filenamePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,89}\.[a-z0-9]{1,10}$/u;
const limit = 8 * 1024 * 1024;
const security = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

function origin(input) {
  const url = new URL(input);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (input !== url.origin || (url.protocol !== "https:" && !loopback)) throw new Error("Expected a trusted HTTPS or local origin");
  return url.origin;
}

function configuration(value) {
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).length > 250) {
    throw new Error("Invalid private download map");
  }
  const map = new Map();
  for (const [name, item] of Object.entries(value)) {
    if (!key.test(name) || !item || Object.keys(item).length !== 4 ||
        typeof item.sku !== "string" || !key.test(item.sku) ||
        typeof item.product !== "string" || !key.test(item.product) || typeof item.file !== "string" ||
        !filenamePattern.test(item.file) || typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(item.sha256)) {
      throw new Error("Invalid private download entry");
    }
    map.set(name, { ...item });
  }
  return map;
}

async function upstream(base, path, session) {
  const response = await fetch(base + path, {
    redirect: "error", credentials: "omit", signal: AbortSignal.timeout(3500),
    headers: session && { Authorization: session },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if ([401, 403, 404].includes(response.status)) return null;
    throw new Error("Upstream is unavailable");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("Upstream response is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function verifiedFile(root, file) {
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw new Error("Private directory permissions required");
  const handle = await open(join(root, file.file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.size < 1 || info.size > limit) {
      throw new Error("Private file is unavailable");
    }
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw new Error("Private file changed during verification");
      offset += bytesRead;
    }
    const size = (await handle.stat()).size;
    if (size !== info.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw new Error("Private file verification failed");
    }
    return bytes;
  } finally { await handle.close(); }
}

export function createDownloadsServer({ cmsOrigin, commerceOrigin, root, files }) {
  const cms = origin(cmsOrigin);
  const commerce = origin(commerceOrigin);
  const entries = configuration(files);
  const deny = (res, status, message) => res.writeHead(status, { ...security, "Content-Type": "text/plain; charset=utf-8" }).end(message);
  return createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") return deny(response, 200, "ready");
      const match = /^\/downloads\/([a-f0-9-]{36})\/([a-z0-9_-]{2,64})$/u.exec(request.url ?? "");
      if (request.method !== "GET" || request.headers.origin || !match || !idPattern.test(match[1]) || !entries.has(match[2])) {
        return deny(response, 404, "Download unavailable");
      }
      const credential = request.headers.authorization ?? "";
      if (!/^Bearer cms_session_[a-f0-9]{64}$/u.test(credential)) return deny(response, 401, "CMS session required");
      const catalog = await upstream(cms, "/v1/extensions/catalog");
      if (!catalog?.data?.plugins?.some(item => item.status === "active" && item.manifest?.key === "digital_downloads")) {
        return deny(response, 404, "Download unavailable");
      }
      const order = await upstream(commerce, "/v1/orders/" + match[1], credential);
      const file = entries.get(match[2]);
      if (order?.id !== match[1] || order.state !== "paid" || !Number.isSafeInteger(order.total_minor) ||
          !Number.isSafeInteger(order.refunded_minor) || order.refunded_minor < 0 || order.refunded_minor >= order.total_minor ||
          !order.lines?.some(item => item.sku === file.sku && item.product === file.product && item.quantity > 0)) {
        return deny(response, 404, "Download unavailable");
      }
      const bytes = await verifiedFile(root, file);
      return response.writeHead(200, {
        ...security, "Content-Type": "application/octet-stream", "Content-Length": bytes.length,
        "Content-Disposition": 'attachment; filename="' + file.file + '"',
      }).end(bytes);
    } catch {
      if (!response.destroyed) return deny(response, 503, "Download temporarily unavailable");
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.DOWNLOADS_PORT ?? 4295);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid DOWNLOADS_PORT");
  const files = JSON.parse(await readFile(process.env.DOWNLOADS_MAP, "utf8"));
  createDownloadsServer({
    cmsOrigin: process.env.CMS_ORIGIN, commerceOrigin: process.env.COMMERCE_ORIGIN,
    root: process.env.DOWNLOADS_ROOT, files,
  }).listen(port, "127.0.0.1");
}
