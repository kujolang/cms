import { createHash } from "node:crypto";

export class MediaError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const check = (condition, status, message) => { if (!condition) throw new MediaError(status, message); };
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const permits = (actor, permission) => actor.permissions?.some((value) => value === "*" || value === permission ||
  (typeof value === "string" && value.endsWith(".*") && permission.startsWith(value.slice(0, -1))));

const managedKey = /^[a-f0-9]{32}\.(?:png|jpe?g|gif|webp|pdf)$/u;
const byteLimit = 8 * 1024 * 1024;
const names = ["cover_image", "featured_image", "og_image_url", "image_url"];
const ids = ["cover_media", "cover_media_id", "featured_media", "featured_media_id", "media_id"];
function record(raw) { return raw && typeof raw === "object" && !Array.isArray(raw); }

export function metadata(input) {
  if (typeof input !== "string" || input.length > 128 * 1024) return null;
  try {
    const value = JSON.parse(input);
    return record(value) ? value : null;
  } catch { return null; }
}

function safeUrl(input, base) {
  if (typeof input !== "string" || input.length > 2048 || input.startsWith("//") ||
      (!input.startsWith("/") && !/^https?:\/\//iu.test(input)) || /[\r\n\u0000\\]/u.test(input)) return null;
  try {
    const url = new URL(input, base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

export function publicMedia(row, publicOrigin) {
  const meta = metadata(row.meta_json);
  return { id: row.id, filename: row.filename, mime_type: row.mime_type, size_bytes: row.size_bytes, alt_text: row.alt_text,
    title: typeof meta?.title === "string" ? meta.title : "", public_url: safeUrl(row.storage_path, publicOrigin)?.href ?? null,
    updated_at: String(row.updated_at) };
}

export function managedMedia(row) {
  const meta = metadata(row.meta_json);
  if (meta?.storage_adapter !== "filesystem" || !managedKey.test(meta.object_key ?? "") ||
      !positive(row.size_bytes) || row.size_bytes > byteLimit) return null;
  return { key: meta.object_key, size: row.size_bytes, maxBytes: Math.ceil(row.size_bytes / 3) * 4 + 2048 };
}

export function actualDigest(file, managed) {
  check(file?.object_key === managed.key && file.size_bytes === managed.size && typeof file.data_base64 === "string" &&
    file.data_base64.length === Math.ceil(managed.size / 3) * 4, 422, "CMS media bytes do not match the managed record.");
  const bytes = Buffer.from(file.data_base64, "base64");
  check(bytes.length === managed.size && bytes.toString("base64") === file.data_base64, 422, "CMS media bytes are invalid.");
  return createHash("sha256").update(bytes).digest("hex");
}

export function buildUsageMatcher(media, publicOrigin, cmsOrigin) {
  const recorded = safeUrl(media.storage_path, publicOrigin);
  const managed = managedMedia(media);
  const cmsFile = managed ? new URL("/v1/media/files/" + managed.key, cmsOrigin) : null;
  function url(value) {
    const possible = safeUrl(value, publicOrigin);
    if (!possible) return false;
    if (recorded?.href === possible.href) return true;
    if (!managed) return false;
    return [recorded, cmsFile].some((known) => known && known.origin === possible.origin && known.pathname === possible.pathname);
  }
  function mediaId(value) { return positive(value) && value === media.id; }
  return { url, mediaId };
}

function typedFields(fields, values, path, match, emit, budget, depth = 0) {
  if (!record(fields) || !record(values)) return;
  if (depth > 5 || budget.fields <= 0) {
    budget.truncated = true;
    return;
  }
  for (const [name, field] of Object.entries(fields)) {
    if (--budget.fields < 0) {
      budget.truncated = true;
      return;
    }
    if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(name) || !Object.hasOwn(values, name) || !record(field)) continue;
    const value = values[name];
    const fieldPath = path + "." + name;
    if (field.type === "media" && match.mediaId(value)) emit(fieldPath);
    if (field.type === "group") typedFields(field.fields, value, fieldPath, match, emit, budget, depth + 1);
    if (field.type === "repeater" && Array.isArray(value)) {
      budget.truncated ||= value.length > 50;
      value.slice(0, 50).forEach((item, index) => typedFields(field.fields, item, fieldPath + "[" + index + "]", match, emit, budget, depth + 1));
    }
  }
}

export function entryUsage(entry, model, match) {
  const meta = metadata(entry.meta_json);
  const found = new Set();
  let truncated = !meta && typeof entry.meta_json === "string" && entry.meta_json.length > 0;
  function emit(path) {
    if (found.size < 32) found.add(path);
    else if (!found.has(path)) truncated = true;
  }
  const body = typeof entry.body === "string" ? entry.body.slice(0, 256 * 1024) : "";
  for (const item of body.matchAll(/\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^)]*["'])?\s*\)|\b(?:src|href|poster)\s*=\s*["']([^"']+)["']/giu)) {
    if (match.url(item[1] ?? item[2])) emit("body");
  }
  truncated ||= typeof entry.body === "string" && entry.body.length > body.length;
  if (meta) {
    for (const key of names) if (match.url(meta[key])) emit("meta." + key);
    for (const key of ids) if (match.mediaId(meta[key])) emit("meta." + key);
    if (match.url(meta.seo?.og_image_url)) emit("meta.seo.og_image_url");
    if (meta.blocks?.schema === "kujo.cms.blocks/v1" && Array.isArray(meta.blocks.blocks)) {
      let budget = 1024;
      function visit(value, path, depth) {
        // Three valid accordion layers plus a gallery reach depth 15.
        if (--budget < 0 || depth > 16) {
          truncated = true;
          return;
        }
        if (Array.isArray(value)) {
          for (let index = 0; index < value.length && budget > 0; index += 1) visit(value[index], path + "[" + index + "]", depth + 1);
          return;
        }
        if (!record(value)) return;
        if (value.type === "feature" && record(value.action) && match.url(value.action.href)) emit(path + ".action.href");
        for (const [key, item] of Object.entries(value)) {
          if (!/^[a-z][a-z0-9_]{0,63}$/u.test(key)) continue;
          const next = path + "." + key;
          const urlField = ["src", "url", "poster"].includes(key) ||
            (value.type === "button" && key === "href") ||
            (value.type === "quotation" && key === "cite") ||
            (value.type === "video" && key === "captions");
          if (urlField && match.url(item)) emit(next);
          else if (key === "media_id" && match.mediaId(item)) emit(next);
          else if (Array.isArray(item) || record(item)) visit(item, next, depth + 1);
        }
      }
      visit(meta.blocks.blocks, "meta.blocks.blocks", 0);
      truncated ||= budget <= 0;
    }
    const custom = model?.custom_fields;
    if (custom?.schema === "kujo.cms.custom-fields/v1") {
      const limits = { fields: 2000, truncated: false };
      typedFields(custom.fields, meta.custom_fields, "meta.custom_fields", match, emit, limits);
      truncated ||= limits.truncated;
    }
  }
  return { matches: [...found], truncated };
}
