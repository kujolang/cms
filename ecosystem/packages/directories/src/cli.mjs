import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { directoryModel, draftListing, searchListings } from "./index.mjs";

async function read(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Expected a regular file");
    const buffer = Buffer.alloc(65537);
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position);
      if (bytesRead === 0) break;
      position += bytesRead;
    }
    if (position === buffer.length) throw new Error("Directory data exceeds 64 KiB");
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(buffer.subarray(0, position)));
  } finally { await file.close(); }
}

async function api(base, path, body) {
  const headers = { Accept: "application/json" };
  if (body) {
    const token = process.env.CMS_API_TOKEN;
    if (!token) throw new Error("CMS_API_TOKEN is required for directory writes");
    headers.Authorization = "Bearer " + token;
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = "directory-" + createHash("sha256").update(JSON.stringify([path, body])).digest("hex");
  }
  const result = await fetch(base + path, { method: body ? "POST" : "GET", headers,
    ...(body && { body: JSON.stringify(body) }), redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!result.ok) {
    void result.body?.cancel().catch(() => {});
    throw new Error(`CMS returned HTTP ${result.status}`);
  }
  const reader = result.body.getReader();
  const bytes = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4 * 1024 * 1024) {
        void reader.cancel().catch(() => {});
        throw new Error("CMS directory response exceeds 4 MiB");
      }
      bytes.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(bytes)));
  if (data.ok !== true || !data.data) throw new Error("Invalid CMS response");
  return data.data;
}

const [action, location, configurationFile, argument, ...extra] = process.argv.slice(2);
try {
  if (!["model", "submit", "search"].includes(action) || !location || !configurationFile || extra.length ||
      (action === "submit" && !argument) || (action === "model" && argument)) throw new Error("Usage: npm run cli -- model|submit|search CMS_ORIGIN CONFIG.json [INPUT.json]");
  const origin = new URL(location);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
  if (!(origin.protocol === "https:" || (origin.protocol === "http:" && loopback)) ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Invalid CMS origin");
  const configuration = await read(configurationFile);
  const model = directoryModel(configuration);
  let result;
  if (action === "model") result = await api(origin.origin, "/v1/content-types", model);
  if (action === "submit") result = await api(origin.origin, "/v1/entries", draftListing(configuration, await read(argument)));
  if (action === "search") {
    const entries = [];
    const ids = new Set();
    let total;
    const pageSize = 50;
    for (let offset = 0; offset < 300; offset += pageSize) {
      const query = new URLSearchParams({ content_type: model.type_key, status: "published", include: "terms",
        limit: String(pageSize), offset: String(offset) });
      const page = await api(origin.origin, "/v1/entries?" + query);
      if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < offset ||
          page.items.length !== Math.min(pageSize, page.total - offset) || (total !== undefined && total !== page.total)) {
        throw new Error("CMS directory listing changed while paging; retry the search");
      }
      total = page.total;
      for (const item of page.items) {
        if (!Number.isSafeInteger(item?.id) || item.id <= 0 || ids.has(item.id)) {
          throw new Error("CMS directory listing contains invalid or duplicate entries; retry the search");
        }
        ids.add(item.id);
        entries.push(item);
      }
      if (entries.length >= total) break;
    }
    result = { ...searchListings(entries, configuration, argument ? await read(argument) : {}), truncated: total > entries.length };
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
