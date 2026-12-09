import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

const key = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const slug = /^[a-z0-9][a-z0-9_-]{1,127}$/u;
const version = /^\d+\.\d+\.\d+$/u;
const filename = /^[a-z0-9][a-z0-9_-]{1,60}\.(?:webp|png|jpe?g|gif)$/u;
const secret = /(?:^|[_-])(?:api[_-]?key|password|token|secret|bearer|credential|private[_-]?key)(?:$|[_-])/iu;
const reserved = new Set(["__proto__", "constructor", "prototype"]);
const fail = path => { throw new TypeError(`Invalid blueprint field: ${path}`); };
const match = (value, pattern, path) => {
  if (typeof value !== "string" || !pattern.test(value)) fail(path);
};
const dict = (value, fields, path) => {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(name => reserved.has(name) || (fields && !fields.includes(name)))) fail(path);
};
const text = (value, limit, path, min = 1) => {
  if (typeof value !== "string" || value !== value.trim() || value.length < min || value.length > limit || value.includes("\0")) fail(path);
};
const limit = (value, max, path) => {
  if (!Array.isArray(value) || value.length > max) fail(path);
};

function safeData(value, path, depth = 0) {
  if (depth > 7) fail(path);
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return;
  if (typeof value === "string") return text(value, 8000, path, 0);
  if (Array.isArray(value)) {
    limit(value, 50, path);
    for (const entry of value) safeData(entry, path, depth + 1);
    return;
  }
  dict(value, null, path);
  if (Object.keys(value).length > 60) fail(path);
  for (const [name, entry] of Object.entries(value)) {
    if (secret.test(name)) fail(path);
    safeData(entry, path, depth + 1);
  }
}

function unique(records, identity, path) {
  const values = new Set(records.map(identity));
  if (values.size !== records.length) fail(path);
  return values;
}

export function validateBlueprint(value) {
  dict(value, ["schema", "id", "name", "version", "theme", "plugins", "environment",
    "models", "taxonomies", "menus", "entries", "media", "setup", "validation", "recovery"], "document");
  if (value.schema !== "kujo.cms.blueprint/v1") fail("schema");
  match(value.id, /^B(?:0[1-9]|10)$/u, "id");
  text(value.name, 100, "name");
  match(value.version, version, "version");
  dict(value.theme, ["key", "version", "settings"], "theme");
  match(value.theme.key, key, "theme.key");
  match(value.theme.version, version, "theme.version");
  dict(value.theme.settings, null, "theme.settings");
  safeData(value.theme.settings, "theme.settings");

  limit(value.plugins, 20, "plugins");
  for (const item of value.plugins) {
    dict(item, ["key", "version", "required", "config"], "plugin");
    match(item.key, key, "plugin.key");
    match(item.version, version, "plugin.version");
    if (typeof item.required !== "boolean") fail("plugin.required");
    dict(item.config, null, "plugin.config");
    safeData(item.config, "plugin.config");
  }
  unique(value.plugins, item => item.key, "plugins");

  limit(value.environment, 20, "environment");
  value.environment.forEach(name => match(name, /^[A-Z][A-Z_0-9]{2,63}$/u, "environment"));
  for (const prop of ["setup", "validation", "recovery"]) {
    limit(value[prop], 12, prop);
    if (!value[prop].length) fail(prop);
    value[prop].forEach(line => text(line, 500, prop));
  }

  limit(value.models, 15, "models");
  const fields = new Map();
  for (const model of value.models) {
    dict(model, ["key", "label", "singular_label", "description", "fields"], "model");
    match(model.key, key, "model.key");
    text(model.label, 100, "model.label", 2);
    text(model.singular_label, 100, "model.singular_label", 2);
    text(model.description, 500, "model.description", 0);
    dict(model.fields, null, "model.fields");
    const descriptors = Object.entries(model.fields);
    if (descriptors.length > 20) fail("model.fields");
    for (const [name, kind] of descriptors) {
      match(name, key, "model.fields.key");
      if (!["string", "integer", "boolean"].includes(kind) || secret.test(name) || reserved.has(name)) fail("model.fields.type");
    }
    fields.set(model.key, model.fields);
  }
  const modelIds = unique(value.models, model => model.key, "models");
  const taxonomies = new Map();
  limit(value.taxonomies, 15, "taxonomies");
  for (const taxonomy of value.taxonomies) {
    dict(taxonomy, ["key", "label", "terms"], "taxonomy");
    match(taxonomy.key, key, "taxonomy.key");
    text(taxonomy.label, 100, "taxonomy.label", 2);
    limit(taxonomy.terms, 30, "taxonomy.terms");
    for (const term of taxonomy.terms) {
      dict(term, ["slug", "name"], "term");
      match(term.slug, slug, "term.slug");
      text(term.name, 100, "term.name", 2);
    }
    taxonomies.set(taxonomy.key, unique(taxonomy.terms, term => term.slug, "taxonomy.terms"));
  }
  unique(value.taxonomies, taxonomy => taxonomy.key, "taxonomies");

  limit(value.media, 12, "media");
  for (const item of value.media) {
    dict(item, ["key", "file", "sha256", "alt"], "media");
    match(item.key, key, "media.key");
    match(item.file, filename, "media.file");
    match(item.sha256, /^[0-9a-f]{64}$/u, "media.sha256");
    text(item.alt, 250, "media.alt");
  }
  const assetIds = unique(value.media, item => item.key, "media.key");
  unique(value.media, item => item.sha256, "media.sha256");

  limit(value.entries, 60, "entries");
  if (!value.entries.length) fail("entries");
  for (const entry of value.entries) {
    dict(entry, ["type", "slug", "title", "excerpt", "body", "author", "terms", "meta", "cover"], "entry");
    if (!["article", "page"].includes(entry.type) && !modelIds.has(entry.type)) fail("entry.type");
    match(entry.slug, slug, "entry.slug");
    text(entry.title, 200, "entry.title", 2);
    text(entry.excerpt, 500, "entry.excerpt", 0);
    text(entry.body, 12000, "entry.body");
    match(entry.author, slug, "entry.author");
    if (entry.cover !== undefined && !assetIds.has(entry.cover)) fail("entry.cover");
    dict(entry.meta, null, "entry.meta");
    safeData(entry.meta, "entry.meta");
    if (["blueprint", "cover_image", "cover_alt", "custom_fields"].some(name => Object.hasOwn(entry.meta, name))) fail("entry.meta");
    for (const [name, kind] of Object.entries(fields.get(entry.type) ?? {})) {
      if (!Object.hasOwn(entry.meta, name)) fail(`entry.meta.${name}`);
      const valid = kind === "integer" ? Number.isSafeInteger(entry.meta[name]) : typeof entry.meta[name] === kind;
      if (!valid || (name === "bedrooms" && kind === "integer" && (entry.meta[name] < 0 || entry.meta[name] > 30))) fail(`entry.meta.${name}`);
    }
    limit(entry.terms, 30, "entry.terms");
    for (const term of entry.terms) {
      if (typeof term !== "string") fail("entry.terms");
      const [taxonomy, termSlug, extra] = term.split("/");
      if (extra !== undefined || !taxonomies.get(taxonomy)?.has(termSlug)) fail("entry.terms");
    }
    unique(entry.terms, term => term, "entry.terms");
  }
  unique(value.entries, entry => `${entry.type}/${entry.slug}`, "entries");

  limit(value.menus, 4, "menus");
  unique(value.menus, menu => menu?.location, "menus.location");
  for (const menu of value.menus) {
    dict(menu, ["key", "name", "location", "items"], "menu");
    match(menu.key, key, "menu.key");
    text(menu.name, 100, "menu.name", 2);
    match(menu.location, key, "menu.location");
    limit(menu.items, 20, "menu.items");
    for (const item of menu.items) {
      dict(item, ["label", "url"], "menu.item");
      text(item.label, 100, "menu.item.label", 2);
      match(item.url, /^\/(?:[a-z0-9_-]+\/?)*$/u, "menu.item.url");
    }
    unique(menu.items, item => item.url, "menu.items.url");
  }
  unique(value.menus, menu => menu.key, "menus.key");
  return value;
}

async function boundedFile(path, max) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) fail("file");
    const bytes = Buffer.alloc(max + 1);
    let position = 0;
    while (position < bytes.length) {
      const { bytesRead } = await file.read(bytes, position, bytes.length - position);
      if (!bytesRead) return bytes.subarray(0, position);
      position += bytesRead;
    }
    fail("file size");
  } finally {
    await file.close();
  }
}

export async function loadBlueprint(manifestPath) {
  const bytes = await boundedFile(manifestPath, 512 * 1024);
  const value = validateBlueprint(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const mediaDirectory = join(dirname(manifestPath), "media");
  const assets = new Map();
  if (value.media.length && !(await lstat(mediaDirectory)).isDirectory()) fail("media directory");
  for (const item of value.media) {
    const contents = await boundedFile(join(mediaDirectory, item.file), 256 * 1024);
    const type = item.file.split(".").at(-1);
    const validSignature = {
      webp: contents.toString("ascii", 0, 4) === "RIFF" && contents.toString("ascii", 8, 12) === "WEBP",
      png: contents.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
      jpg: contents.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")),
      jpeg: contents.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")),
      gif: /^GIF8[79]a$/u.test(contents.toString("ascii", 0, 6)),
    };
    if (!validSignature[type]) fail(`media.${item.key}.file`);
    const digest = createHash("sha256").update(contents).digest("hex");
    if (digest !== item.sha256) fail(`media.${item.key}.sha256`);
    assets.set(item.key, contents);
  }
  return { value, assets };
}
