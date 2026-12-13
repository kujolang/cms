import { readFileSync } from "node:fs";

export const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
export const slugPattern = /^[a-z0-9_-]{1,128}$/;
const listingFields = "id,content_type_key,title,slug,status,excerpt,author_id,meta_json,published_at";
const pageSize = 100;
const taxonomyLimit = 1_000;

export function jsonObject(raw) {
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Older entries may have empty or invalid metadata.
  }
  return {};
}

export function publicUrl(raw, fallback) {
  const url = new URL(raw || fallback);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("CMS_BASE_URL and JOURNAL_SITE_URL must be HTTP origins");
  }
  return url.origin;
}

export async function readBounded(response, limit) {
  const chunks = [];
  let length = 0;
  if (!response.body) return "";
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw new Error("CMS response exceeds Journal's size limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length).toString("utf8");
}

export function cmsClient(origin) {
  async function request(path, params) {
    // All call sites use CMS-owned paths and encode individual path parameters.
    const url = new URL(path, origin);
    const query = new URLSearchParams(params);
    if (query.size) url.search += `${url.search ? "&" : "?"}${query}`;
    return fetch(url, {
      headers: { Accept: "application/json, application/rss+xml, application/xml, text/javascript" },
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
  }

  async function get(path, params) {
    const response = await request(path, params);
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`CMS returned HTTP ${response.status}`);
    }
    const envelope = JSON.parse(await readBounded(response, 4 * 1024 * 1024));
    if (envelope.ok !== true || !envelope.data) throw new Error("Invalid CMS response");
    return envelope.data;
  }

  async function articles({ limit, offset = 0, author }) {
    const params = {
      content_type: "article", status: "published", include: "terms",
      sort_by: "published_at", sort_dir: "desc", limit, offset,
    };
    if (author) params.author_id = author;
    const { items, total } = await get(`/v1/entries?fields=${listingFields}`, params);
    return {
      items: items.filter((entry) => entry.status === "published" && slugPattern.test(entry.slug)),
      total,
    };
  }

  async function entry(type, slug) {
    const result = await get(`/v1/entries/by-slug/${type}/${encodeURIComponent(slug)}`);
    if (result?.status !== "published" || result.content_type_key !== type || result.slug !== slug) return null;
    if (type === "page") return result;
    const id = Number(result.id);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const withTerms = await get(`/v1/entries/${id}`);
    return withTerms?.status === "published" && Number(withTerms.id) === id &&
      withTerms.content_type_key === type && withTerms.slug === slug ? withTerms : null;
  }

  async function settings() {
    const row = await get("/v1/themes/active");
    const config = row?.theme_key === manifest.key ? jsonObject(row.config_json).settings : {};
    const result = { ...manifest.defaults };
    for (const [key, value] of Object.entries(config || {})) {
      const schema = manifest.settings_schema.properties[key];
      if (schema?.type === "string" && typeof value === "string" && value.trim().length &&
          value.length <= schema.maxLength) {
        result[key] = value;
      }
      if (schema?.type === "integer" && Number.isInteger(value) &&
          value >= schema.minimum && value <= schema.maximum) {
        result[key] = value;
      }
    }
    return result;
  }

  async function menus() {
    const { items } = await get("/v1/menus", { limit: 200 });
    const locations = ["header", "footer"];
    const lists = await Promise.all(locations.map(async (location) => {
      const menu = items.find((item) => item.location === location);
      if (!menu) return [];
      const result = await get(`/v1/menus/${Number(menu.id)}/items`, { limit: 500 });
      return result?.items || [];
    }));
    return Object.fromEntries(locations.map((location, index) => [location, lists[index]]));
  }

  async function taxonomyGroups() {
    const { items } = await get("/v1/taxonomies", { limit: 200 });
    const taxonomies = items.filter((item) => ["category", "tag"].includes(item.taxonomy_key));
    return Promise.all(taxonomies.map(async (taxonomy) => ({
      key: taxonomy.taxonomy_key,
      terms: (await get(`/v1/taxonomies/${Number(taxonomy.id)}/terms`, { limit: 200 }))?.items || [],
    })));
  }

  async function matchingArticles(matchesEntry, { limit, offset }) {
    const selection = [];
    let matches = 0;
    let scanned = 0;
    let total = Infinity;
    while (scanned < total && scanned < taxonomyLimit && matches <= offset + limit) {
      const batch = await articles({ limit: pageSize, offset: scanned });
      total = batch.total;
      scanned += pageSize;
      for (const entry of batch.items) {
        if (!matchesEntry(entry)) continue;
        if (matches >= offset && selection.length < limit) selection.push(entry);
        matches += 1;
      }
    }
    return { items: selection, more: matches > offset + limit, truncated: scanned < total && scanned >= taxonomyLimit };
  }

  return { request, settings, menus, taxonomyGroups, articles, matchingArticles, entry };
}
