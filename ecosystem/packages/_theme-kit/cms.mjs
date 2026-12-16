const limit = 4 * 1024 * 1024;
export const slugPattern = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const articleFields = "id,content_type_key,title,slug,status,excerpt,published_at,updated_at,author_id,meta_json";
export const asObject = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
export function metadata(raw) {
  try { return asObject(JSON.parse(raw)); } catch { return {}; }
}

export function origin(value) {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== "/" || parsed.search || parsed.hash) throw new TypeError("Configure a plain HTTP(S) origin");
  return parsed.origin;
}

export function publicLink(value, external = true) {
  if (typeof value !== "string" || !value || value.length > 2048 ||
      /[\\\u0000-\u0020\u007f]/u.test(value)) return null;
  if (/^\/(?!\/)/u.test(value)) return value;
  if (!external || !value.startsWith("https://")) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

export async function responseText(response, bound = limit) {
  if (!response.body) return "";
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > bound) throw new Error("CMS response exceeded the size budget");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, length).toString("utf8");
}

export function delivery(cmsOrigin, signal) {
  async function fetchPublic(path, query = {}) {
    const target = new URL(path, cmsOrigin);
    const encoded = new URLSearchParams(query);
    if (encoded.size) target.search += `${target.search ? "&" : "?"}${encoded}`;
    return fetch(target, {
      redirect: "error", credentials: "omit", headers: { Accept: "application/json, application/xml, text/javascript" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3500)]) : AbortSignal.timeout(3500),
    });
  }

  // A single page can request several collections and many related entries.
  // Hold each slot through body consumption, under the original page deadline.
  const waiting = [];
  let active = 0;
  async function get(path, query, missing = false) {
    if (active < 2) active++;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      signal?.throwIfAborted();
      return await read(path, query, missing);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  async function read(path, query, missing) {
    const response = await fetchPublic(path, query);
    if (missing && response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`CMS delivery returned HTTP ${response.status}`);
    }
    const { ok, data } = JSON.parse(await responseText(response));
    if (ok !== true || !data) throw new Error("CMS delivery returned an invalid envelope");
    return data;
  }

  async function list(type, { offset = 0, count = 24, author, fields = articleFields, terms = false, relationship, parent } = {}) {
    const query = { content_type: type, status: "published", offset, limit: count, sort_by: "published_at", sort_dir: "desc" };
    if (relationship) Object.assign(query, { relationship, parent_slug: parent });
    if (author && slugPattern.test(author)) query.author_id = author;
    if (terms) query.include = "terms";
    // Kujo's entries contract preserves URL lexemes for projections.
    const result = await get(`/v1/entries?fields=${fields}`, query);
    return { items: result.items.filter((item) => item.status === "published" && slugPattern.test(item.slug)), total: result.total };
  }

  async function entry(type, slug, terms = false) {
    if (!slugPattern.test(type) || !slugPattern.test(slug)) return null;
    const row = await get(`/v1/entries/by-slug/${type}/${slug}`, {}, true);
    if (row?.status !== "published" || row.content_type_key !== type || row.slug !== slug) return null;
    if (!terms) return row;
    const id = Number(row.id);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const expanded = await get(`/v1/entries/${id}`, {}, true);
    return expanded?.status === "published" && Number(expanded.id) === id &&
      expanded.content_type_key === type && expanded.slug === slug ? expanded : null;
  }

  async function settingData(manifest) {
    const active = await get("/v1/themes/active", {}, true);
    const raw = active?.theme_key === manifest.key ? asObject(metadata(active.config_json).settings) : {};
    const result = { ...manifest.defaults };
    for (const [name, spec] of Object.entries(manifest.settings_schema.properties || {})) {
      const value = raw[name];
      if (spec.type === "string" && typeof value === "string" && value.trim() &&
          value.length <= spec.maxLength && (!spec.pattern || new RegExp(spec.pattern, "u").test(value))) result[name] = value;
      if (spec.type === "integer" && Number.isInteger(value) && value >= spec.minimum && value <= spec.maximum) result[name] = value;
      if (spec.type === "boolean" && typeof value === "boolean") result[name] = value;
    }
    return result;
  }

  async function navigation() {
    const { items } = await get("/v1/menus", { limit: 200 });
    const locations = ["header", "footer"];
    const menus = await Promise.all(locations.map(async (location) => {
      const menu = items.find((row) => row.location === location);
      if (!menu) return [];
      const result = await get(`/v1/menus/${Number(menu.id)}/items`, { limit: 300 }, true);
      return (result?.items || []).filter((item) => publicLink(item.url) && item.label);
    }));
    return { header: menus[0], footer: menus[1] };
  }

  async function terms(key) {
    const { items } = await get("/v1/taxonomies", { limit: 200 });
    const taxonomy = items.find((item) => item.taxonomy_key === key);
    if (!taxonomy) return [];
    const result = await get(`/v1/taxonomies/${Number(taxonomy.id)}/terms`, { limit: 200 }, true);
    return result?.items || [];
  }

  async function recent(type, options = {}) {
    const batch = await list(type, { ...options, count: 200 });
    return { ...batch, truncated: batch.items.length < batch.total };
  }

  // Legacy hosts may ignore relationship filters. Never use their first page as a complete join.
  async function related(type, relationship, parent) {
    const items = [];
    let total;
    for (let offset = 0; offset < 10000; offset += 200) {
      const page = await list(type, { relationship, parent, offset, count: 200 });
      if (!Number.isSafeInteger(page.total) || page.total < 0 || (offset && total !== page.total)) {
        throw new Error("Related content changed during pagination");
      }
      total = page.total;
      for (const item of page.items) {
        if (metadata(item.meta_json)[relationship] === parent) items.push(item);
      }
      if (items.length > 1000) throw new Error("Too many related entries");
      if (offset + 200 >= total) return { items };
    }
    throw new Error("Relationship scan exceeded the legacy host budget");
  }

  return { fetchPublic, entry, list, navigation, recent, related, settingData, terms };
}
