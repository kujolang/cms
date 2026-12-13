import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ClaimError, claimStore } from "./claims.mjs";

const key = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const filenamePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,89}\.[a-z0-9]{1,10}$/u;
const limit = 8 * 1024 * 1024;
const security = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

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

async function upstream(base, path, headers) {
  const response = await fetch(base + path, {
    redirect: "error", credentials: "omit", signal: AbortSignal.timeout(3500),
    headers,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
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
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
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

async function claimRequest(request) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new ClaimError(415, "Expected JSON");
  }
  if (Number(request.headers["content-length"]) > 4096) throw new ClaimError(413, "Request is too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw new ClaimError(413, "Request is too large");
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ClaimError(400, "Invalid JSON"); }
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2 ||
      typeof value.order_id !== "string" || !idPattern.test(value.order_id) ||
      typeof value.file_key !== "string" || !key.test(value.file_key)) throw new ClaimError(400, "Provide order_id and file_key");
  return value;
}

function fingerprint(file) {
  const { product, sku, file: name, sha256 } = file;
  return createHash("sha256").update(JSON.stringify([product, sku, name, sha256])).digest("hex");
}

export function createDownloadsServer({ cmsOrigin, commerceOrigin, root, files, policy, now = Date.now }) {
  const cms = origin(cmsOrigin);
  const commerce = origin(commerceOrigin);
  const entries = configuration(files);
  const claims = policy === undefined ? null : claimStore(policy, JSON.stringify([cms, commerce]), now);
  const deny = (res, status, message) => res.writeHead(status, {
    ...security, "Content-Type": "text/plain; charset=utf-8", ...(status === 413 && { Connection: "close" }),
  }).end(message);
  const data = (res, status, value) => res.writeHead(status, { ...security, "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
  const unavailable = res => deny(res, 404, "Download unavailable");

  async function active() {
    const catalog = await upstream(cms, "/v1/extensions/catalog");
    return catalog?.data?.plugins?.some(item => item.status === "active" && item.manifest?.key === "digital_downloads");
  }
  async function eligible(id, file, credential) {
    const order = await upstream(commerce, "/v1/orders/" + id, { Authorization: credential });
    return order?.id === id && order.state === "paid" && Number.isSafeInteger(order.total_minor) &&
      Number.isSafeInteger(order.refunded_minor) && order.refunded_minor >= 0 && order.refunded_minor < order.total_minor &&
      Array.isArray(order.lines) && order.lines.some(item => item?.sku === file.sku && item.product === file.product &&
        Number.isSafeInteger(item.quantity) && item.quantity > 0);
  }
  async function buyer(session) {
    const account = await upstream(cms, "/v1/auth/me", { "x-cms-session": session });
    const user = account?.data?.user;
    if (account?.ok !== true || account.data?.authenticated !== true || user?.status !== "active" ||
        !Number.isSafeInteger(user.id) || user.id < 1) throw new ClaimError(401, "CMS session required");
    return user.id;
  }
  async function prepareDelivery(id, file, credential) {
    if (!await eligible(id, file, credential)) return null;
    const bytes = await verifiedFile(root, file);
    const [enabled, entitled] = await Promise.all([active(), eligible(id, file, credential)]);
    return enabled && entitled ? bytes : null;
  }
  function deliver(response, file, bytes) {
    return response.writeHead(200, {
      ...security, "Content-Type": "application/octet-stream", "Content-Length": bytes.length,
      "Content-Disposition": 'attachment; filename="' + file.file + '"',
    }).end(bytes);
  }

  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const raw = request.url ?? "";
      if (request.method === "GET" && raw === "/health") return deny(response, 200, "ready");
      if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.length > 512 || request.headers.origin) {
        return unavailable(response);
      }
      const direct = claims === null && request.method === "GET" ?
        /^\/downloads\/([a-f0-9-]{36})\/([a-z0-9_-]{2,64})$/u.exec(raw) : null;
      const claimed = claims && request.method === "GET" ?
        /^\/downloads\/claims\/([a-f0-9-]{36})$/u.exec(raw) : null;
      const issuance = claims && request.method === "POST" && raw === "/v1/claims";
      const cancellation = claims && request.method === "DELETE" && /^\/v1\/claims\/([a-f0-9-]{36})$/u.exec(raw);
      const history = claims && request.method === "GET" && raw.split("?", 1)[0] === "/v1/history";
      if ((!direct || !idPattern.test(direct[1]) || !entries.has(direct[2])) &&
          (!claimed || !idPattern.test(claimed[1])) && (!cancellation || !idPattern.test(cancellation[1])) &&
          !issuance && !history) return unavailable(response);

      const credential = request.headers.authorization ?? "";
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(credential)?.[1];
      if (!session) return deny(response, 401, "CMS session required");
      if (!await active()) return unavailable(response);
      if (direct) {
        const file = entries.get(direct[2]);
        const bytes = await prepareDelivery(direct[1], file, credential);
        if (!bytes) return unavailable(response);
        if (response.destroyed) return;
        return deliver(response, file, bytes);
      }

      const owner = await buyer(session);
      if (cancellation) {
        if (!claims.cancel(cancellation[1], owner)) return unavailable(response);
        return response.writeHead(204, security).end();
      }
      if (issuance) {
        const { order_id, file_key } = await claimRequest(request);
        const file = entries.get(file_key);
        if (!file || !await eligible(order_id, file, credential)) return unavailable(response);
        const grant = claims.issue(owner, order_id, file_key, fingerprint(file));
        return data(response, 200, { claim_id: grant.id, path: "/downloads/claims/" + grant.id,
          expires_at: new Date(grant.expiry).toISOString(), remaining: grant.remaining });
      }
      if (history) {
        const params = new URL(raw, cms).searchParams;
        const filters = Object.fromEntries(params);
        const { order_id: orderId = null, file_key: fileKey = null, offset: rawOffset = "0" } = filters;
        const from = filters.from === undefined ? null : Date.parse(filters.from);
        const before = filters.before === undefined ? null : Date.parse(filters.before);
        const valid = (value, raw) => value === null || Number.isFinite(value) && new Date(value).toISOString() === raw;
        const offset = Number(rawOffset);
        if (params.size !== Object.keys(filters).length ||
            Object.keys(filters).some(key => !["order_id", "file_key", "from", "before", "offset"].includes(key)) ||
            (orderId !== null && !idPattern.test(orderId)) || (fileKey !== null && !/^[a-z0-9_-]{2,64}$/u.test(fileKey)) ||
            !valid(from, filters.from) || !valid(before, filters.before) || (from !== null && before !== null && from >= before) ||
            !/^\d{1,6}$/u.test(rawOffset) || offset > 100000 || offset % 25 !== 0) {
          throw new ClaimError(400, "Use exact download history filters and an offset in multiples of 25");
        }
        const page = claims.history(owner, offset, { orderId, fileKey, from, before });
        const items = page.slice(0, 25).map(item => ({ ...item, delivered_at: new Date(item.delivered_at).toISOString() }));
        const next = page.length === 26 ? offset + 25 : null;
        return data(response, 200, { items, offset, next_offset: next !== null && next <= 100_000 ? next : null,
          ...(next !== null && next > 100_000 && { truncated: true }) });
      }
      const reference = claims.find(claimed[1], owner);
      const file = reference && entries.get(reference.file_key);
      if (!file || reference.fingerprint !== fingerprint(file)) return unavailable(response);
      const bytes = await prepareDelivery(reference.order_id, file, credential);
      if (!bytes) return unavailable(response);
      if (response.destroyed) return;
      claims.consume(reference.id, owner, reference.fingerprint);
      return deliver(response, file, bytes);
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      if (error instanceof ClaimError) return deny(response, error.status, error.message);
      return deny(response, 503, "Download temporarily unavailable");
    }
  });
  if (claims) server.once("close", () => claims.close());
  return server;
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let length = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      length += chunk.length;
      if (length > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.DOWNLOADS_PORT ?? 4295);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid DOWNLOADS_PORT");
  const files = await loadConfiguration(process.env.DOWNLOADS_MAP);
  const policy = process.env.DOWNLOADS_POLICY ? await loadConfiguration(process.env.DOWNLOADS_POLICY) : undefined;
  createDownloadsServer({
    cmsOrigin: process.env.CMS_ORIGIN, commerceOrigin: process.env.COMMERCE_ORIGIN,
    root: process.env.DOWNLOADS_ROOT, files, policy,
  }).listen(port, "127.0.0.1");
}
