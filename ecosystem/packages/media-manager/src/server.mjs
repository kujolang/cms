import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { canEdit, canRead, openCollections } from "./collections.mjs";
import { actualDigest, buildUsageMatcher, check, entryUsage, managedMedia, MediaError, metadata, positive, publicMedia } from "./media.mjs";
import { fetchJson, origin } from "./http.mjs";

const searchKey = value => value.normalize("NFC").toLowerCase().normalize("NFC");

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 16 * 1024;
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new MediaError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new MediaError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new MediaError(413, "Request exceeds 16 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new MediaError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new MediaError(400, "Unsupported media fields.");
  }
  return data;
}

export function createMediaServer({
  cmsOrigin, publicOrigin, statusBearer, databasePath = ".data/media-manager.sqlite", now,
} = {}) {
  const base = origin(cmsOrigin);
  const site = origin(publicOrigin ?? cmsOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32) throw new Error("Set a dedicated Media Manager status bearer.");
  const status = digest("Bearer " + statusBearer);
  const collections = openCollections({ path: databasePath, now });
  const mediaUpdates = new Set();

  async function cms(path, session, { method = "GET", body, size = 4 * 1024 * 1024, signal } = {}) {
    const headers = session ? { "x-cms-session": session } : {};
    if (body) headers["content-type"] = "application/json";
    const reply = await fetchJson(base + path, { method, body: body ? JSON.stringify(body) : undefined, headers,
      maxBytes: size, signal, cache: "no-store" });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new MediaError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }
  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((item) => item.status === "active" && item.manifest?.key === "media_manager")) {
      throw new MediaError(404, "Media Manager is inactive.");
    }
  }
  function idList(values, max) {
    check(Array.isArray(values) && values.length <= max && values.every(positive) && new Set(values).size === values.length,
      400, "Provide distinct CMS media IDs.");
    return values;
  }
  function filters(params, allowed) {
    check(new Set(params.keys()).size === params.size && [...params.keys()].every(key => allowed.includes(key)),
      400, "Unknown or repeated media filter.");
  }
  function integer(value, fallback, minimum, maximum) {
    check(value === null || /^\d{1,16}$/u.test(value), 400, "Invalid pagination value.");
    const number = value === null ? fallback : Number(value);
    check(Number.isSafeInteger(number) && number >= minimum && number <= maximum, 400, "Invalid pagination value.");
    return number;
  }
  async function bundle(ids, token) {
    const result = [];
    const signal = AbortSignal.timeout(6000);
    for (let offset = 0; offset < ids.length; offset += 5) {
      result.push(...await Promise.all(ids.slice(offset, offset + 5).map((id) => cms("/v1/media/" + id, token, { signal }))));
    }
    return result;
  }

  async function usage(id, token, limit) {
    const signal = AbortSignal.timeout(15_000);
    const [media, types] = await Promise.all([cms("/v1/media/" + id, token, { signal }),
      cms("/v1/content-types?limit=200", token, { signal })]);
    const found = [];
    const models = new Map(types.items.map((item) => [item.type_key, metadata(item.supports_json)]));
    const match = buildUsageMatcher(media, site, base);
    let scanned = 0;
    let total = Number.MAX_SAFE_INTEGER;
    const modelInventoryComplete = types.total === types.items.length;
    let referenceScanComplete = true;
    while (scanned < limit && scanned < total) {
      const batch = Math.min(10, limit - scanned);
      const result = await cms("/v1/entries?limit=" + batch + "&offset=" + scanned +
        "&fields=id,content_type_key,slug,title,status,body,meta_json", token, { signal });
      check(Array.isArray(result.items) && Number.isSafeInteger(result.total), 503, "CMS entry projection is invalid.");
      total = result.total;
      if (!result.items.length) break;
      for (const entry of result.items) {
        const occurrence = entryUsage(entry, models.get(entry.content_type_key), match);
        referenceScanComplete &&= !occurrence.truncated;
        if (occurrence.matches.length) found.push({ id: entry.id, content_type: entry.content_type_key, slug: entry.slug,
          title: entry.title, status: entry.status, matches: occurrence.matches });
      }
      scanned += result.items.length;
    }
    const coverage = { entries_complete: scanned === total, models_complete: modelInventoryComplete,
      references_complete: referenceScanComplete };
    return { media: publicMedia(media, site), scanned, total, truncated: !Object.values(coverage).every(Boolean),
      coverage, entries: found };
  }

  async function duplicates(ids, token) {
    check(ids.length >= 2, 400, "Supply at least two media IDs.");
    const files = await bundle(ids, token);
    const unverified = [];
    const groups = new Map();
    let budget = 64 * 1024 * 1024;
    const signal = AbortSignal.timeout(20_000);
    for (const row of files) {
      const source = managedMedia(row);
      if (!source) { unverified.push({ id: row.id, reason: "unmanaged_or_over_file_limit" }); continue; }
      if (source.size > budget) { unverified.push({ id: row.id, reason: "byte_budget" }); continue; }
      budget -= source.size;
      let digestValue;
      try {
        const file = await cms("/v1/media/files/" + source.key, token, { size: source.maxBytes, signal });
        digestValue = actualDigest(file, source);
      } catch {
        unverified.push({ id: row.id, reason: "cms_bytes_unavailable" });
        continue;
      }
      const prior = groups.get(digestValue) ?? { sha256: digestValue, size_bytes: source.size, ids: [] };
      prior.ids.push(row.id);
      groups.set(digestValue, prior);
    }
    return { checked: files.length - unverified.length, duplicates: [...groups.values()].filter((group) => group.ids.length > 1), unverified };
  }

  async function edit(id, token, input) {
    if (mediaUpdates.has(id)) throw new MediaError(409, "Media metadata is already being updated.");
    mediaUpdates.add(id);
    try {
      const before = await cms("/v1/media/" + id, token);
      check(typeof input.expected_updated_at === "string" && input.expected_updated_at === String(before.updated_at),
        409, "CMS media changed. Review the current record.");
      const changes = {};
      for (const [name, maximum] of [["filename", 255], ["alt_text", 500], ["title", 160]]) {
        if (!Object.hasOwn(input, name)) continue;
        check(typeof input[name] === "string" && input[name].length <= maximum &&
          !/[\u0000-\u001f]/u.test(input[name]), 400, "Invalid " + name + ".");
        const value = input[name].trim();
        if (name === "filename") check(value && !/[\\/]/u.test(value), 400, "Use a simple filename.");
        if (name === "title") {
          const previous = metadata(before.meta_json);
          check(previous, 409, "CMS media metadata could not be preserved.");
          if (previous.title !== value) changes.meta = { ...previous, title: value };
        } else if (before[name] !== value) changes[name] = value;
      }
      if (!Object.keys(changes).length) return { media: publicMedia(before, site), changed: false };
      const after = await cms("/v1/media/" + id, token, { method: "PATCH", body: changes });
      return { media: publicMedia(after, site), changed: true };
    } finally { mediaUpdates.delete(id); }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new MediaError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const bearer = request.headers.authorization ?? "";
      if (request.headers.origin) throw new MediaError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(bearer), status)) throw new MediaError(401, "The status bearer is required.");
        return send(response, 200, collections.stats());
      }
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(bearer)?.[1];
      if (!token) throw new MediaError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", token);
      const actor = identity.user;
      if (!identity.authenticated || !positive(actor?.id) || actor.status !== "active") throw new MediaError(401, "The CMS session is inactive.");
      if (!canRead(actor)) throw new MediaError(403, "Media read permission is required.");
      await active();

      if (method === "GET" && pathname === "/v1/media") {
        filters(searchParams, ["q", "mime", "offset"]);
        const query = searchKey((searchParams.get("q") ?? "").trim());
        const mime = searchParams.get("mime") ?? "";
        check(query.length <= 120 && (!mime || /^[a-z0-9+.-]+\/[a-z0-9+.-]+$/u.test(mime)), 400, "Invalid media filters.");
        const offset = integer(searchParams.get("offset"), 0, 0, 100_000);
        const data = await cms("/v1/media?limit=100&offset=" + offset, token);
        check(Array.isArray(data?.items) && Number.isSafeInteger(data.total) && data.total >= 0 &&
          data.items.length <= Math.min(100, Math.max(0, data.total - offset)) &&
          (data.items.length > 0 || offset >= data.total), 503, "CMS media page is invalid.");
        const items = data.items.map((row) => publicMedia(row, site)).filter((item) => (!mime || item.mime_type === mime) &&
          (!query || [item.filename, item.alt_text, item.title].some((value) => searchKey(String(value ?? "")).includes(query))));
        const end = offset + data.items.length;
        const hasMore = end < data.total;
        return send(response, 200, { items, scanned: data.items.length, total: data.total, offset,
          next_offset: hasMore && end <= 100_000 ? end : null,
          ...(hasMore && end > 100_000 && { truncated: true }),
        });
      }
      const detail = /^\/v1\/media\/([1-9][0-9]{0,14})$/u.exec(pathname);
      if (method === "GET" && detail) return send(response, 200, { media: publicMedia(await cms("/v1/media/" + detail[1], token), site) });
      if (method === "PATCH" && detail) {
        check(canEdit(actor), 403, "Media manager permission is required.");
        return send(response, 200, await edit(Number(detail[1]), token, await read(request, ["expected_updated_at", "filename", "alt_text", "title"])));
      }
      const asset = /^\/v1\/usage\/([1-9][0-9]{0,14})$/u.exec(pathname);
      if (method === "GET" && asset) {
        filters(searchParams, ["limit"]);
        return send(response, 200, await usage(Number(asset[1]), token, integer(searchParams.get("limit"), 100, 1, 200)));
      }
      if (method === "POST" && pathname === "/v1/duplicates") {
        const input = await read(request, ["media_ids"]);
        return send(response, 200, await duplicates(idList(input.media_ids, 20), token));
      }
      if (method === "GET" && pathname === "/v1/collections") {
        filters(searchParams, ["offset", "limit", "media_id"]);
        return send(response, 200, {
          collections: collections.list(actor, integer(searchParams.get("offset"), 0, 0, 100_000), {
            limit: integer(searchParams.get("limit"), 100, 1, 100),
            mediaId: searchParams.has("media_id") ? integer(searchParams.get("media_id"), 0, 1, Number.MAX_SAFE_INTEGER) : null,
          }),
        });
      }
      const collection = /^\/v1\/collections\/([a-z][a-z0-9_-]{0,63})$/u.exec(pathname);
      if (collection && method === "GET") return send(response, 200, { collection: collections.get(actor, collection[1]) });
      if (collection && method === "PATCH") {
        const input = await read(request, ["name", "expected_version"]);
        return send(response, 200, collections.rename(actor, collection[1], input.name, input.expected_version));
      }
      if (collection && method === "DELETE") {
        filters(searchParams, ["expected_version"]);
        const expected = integer(searchParams.get("expected_version"), null, 1, Number.MAX_SAFE_INTEGER);
        check(expected !== null, 400, "An expected collection version is required.");
        return send(response, 200, collections.remove(actor, collection[1], expected));
      }
      if (method === "POST" && pathname === "/v1/collections") {
        check(canEdit(actor), 403, "Media manager permission is required.");
        const input = await read(request, ["key", "name", "media_ids", "expected_version"]);
        await bundle(idList(input.media_ids, 50), token);
        return send(response, 200, collections.set(actor, input));
      }
      return send(response, 404, { error: "Unknown media operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof MediaError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Media Manager could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => collections.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createMediaServer({
    cmsOrigin: process.env.MEDIA_MANAGER_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    publicOrigin: process.env.MEDIA_MANAGER_PUBLIC_ORIGIN,
    statusBearer: process.env.MEDIA_MANAGER_STATUS_BEARER, databasePath: process.env.MEDIA_MANAGER_DATABASE_PATH,
  });
  const host = process.env.MEDIA_MANAGER_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.MEDIA_MANAGER_PORT ?? 4335), host, () => console.log("Media Manager listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
