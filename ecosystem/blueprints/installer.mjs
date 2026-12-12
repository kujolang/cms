import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

function origin(value) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("CMS_BASE_URL must be an HTTPS origin or loopback HTTP origin");
  }
  return url.origin;
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  const chunks = [];
  let length = 0;
  if (!reader) throw new Error("CMS returned an empty response");
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 4 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("CMS response exceeds blueprint read limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function cmsClient(base, token) {
  const endpoint = origin(base);
  if (!token) throw new Error("CMS_API_TOKEN is required for blueprint operations");
  return async (path, { payload, replay, missing = false } = {}) => {
    if (!path.startsWith("/v1/")) throw new Error("Invalid blueprint CMS route");
    const headers = { Accept: "application/json", Authorization: `Bearer ${token}` };
    if (payload) headers["Content-Type"] = "application/json";
    if (replay) headers["Idempotency-Key"] = replay;
    const result = await fetch(endpoint + path, {
      method: payload ? "POST" : "GET",
      headers,
      ...(payload && { body: JSON.stringify(payload) }),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (missing && result.status === 404) {
      await result.body?.cancel();
      return null;
    }
    if (!result.ok) {
      await result.body?.cancel();
      throw new Error(`${path} returned CMS HTTP ${result.status}`);
    }
    const envelope = await boundedJson(result);
    if (envelope.ok !== true || !envelope.data) throw new Error("Invalid CMS response envelope");
    return envelope.data;
  };
}

async function list(request, path) {
  const items = [];
  const ids = new Set();
  const size = 100;
  let total;
  for (let offset = 0; offset < 5000; offset += size) {
    const page = await request(`${path}?limit=${size}&offset=${offset}`);
    if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0 ||
        page.items.length !== Math.min(size, page.total - offset)) {
      throw new Error(`Invalid CMS listing for ${path}`);
    }
    total ??= page.total;
    if (total !== page.total) throw new Error(`CMS listing changed during preview for ${path}`);
    if (total > 5000) throw new Error(`CMS listing exceeds blueprint preview limit for ${path}`);
    for (const item of page.items) {
      if (!Number.isSafeInteger(item?.id) || item.id < 1 || ids.has(item.id)) {
        throw new Error(`Invalid or repeated resource ID in CMS listing for ${path}`);
      }
      ids.add(item.id);
    }
    items.push(...page.items);
    if (items.length === total) return items;
  }
  throw new Error(`Incomplete CMS listing for ${path}`);
}

const stable = value => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
};
const same = isDeepStrictEqual;
const metadata = raw => typeof raw === "string" ? JSON.parse(raw) : raw;
const matches = (current, expected) => Object.entries(expected).every(([key, value]) => same(current?.[key], value));
const safeMediaUrl = value => typeof value === "string" &&
  (/^\/media\/[a-z0-9._-]+$/u.test(value) || /^https:\/\/[^/\s@]+\/[^\s]*$/u.test(value));

function dependencyStatus(packageEntry, desiredVersion) {
  if (!packageEntry) return "missing";
  if (packageEntry.manifest?.version !== desiredVersion) return "version-mismatch";
  return packageEntry.status === "active" ? "active" : "inactive";
}

export async function planBlueprint(input, request, env = process.env) {
  const { value, assets } = input;
  const installed = await request("/v1/extensions/manage");
  if (!Array.isArray(installed.themes) || !Array.isArray(installed.plugins)) throw new Error("Invalid installed catalog");
  const theme = installed.themes.find(item => item.manifest?.key === value.theme.key);
  const dependencies = [
    { kind: "theme", key: value.theme.key, version: value.theme.version, required: true, status: dependencyStatus(theme, value.theme.version) },
    ...value.plugins.map(item => ({
      kind: "plugin", key: item.key, version: item.version, required: item.required,
      status: dependencyStatus(installed.plugins.find(pkg => pkg.manifest?.key === item.key), item.version),
    })),
  ];
  if (dependencies[0].status === "active") {
    const active = await request("/v1/themes/active");
    const settings = metadata(active.config_json)?.settings ?? {};
    if (active.theme_key !== value.theme.key || !matches(settings, value.theme.settings)) {
      dependencies[0].status = "configuration-required";
    }
  }
  const missingEnvironment = value.environment.filter(name => !env[name]);
  const lookup = new Map();
  const operations = [];
  const rows = [];
  function add(kind, identity, current, equal, path, payload, reason) {
    const ref = `${kind}:${identity}`;
    const state = reason || (current && !equal ? "conflict" : current ? "unchanged" : "create");
    rows.push({ kind, identity, state });
    if (current) lookup.set(ref, current);
    if (state === "create") operations.push({ ref, path, payload });
  }
  const [models, taxonomies, menus, media] = await Promise.all([
    value.models.length ? list(request, "/v1/content-types") : [],
    value.taxonomies.length ? list(request, "/v1/taxonomies") : [],
    value.menus.length ? list(request, "/v1/menus") : [],
    value.media.length ? list(request, "/v1/media") : [],
  ]);

  for (const model of value.models) {
    const expected = { type_key: model.key, label: model.label, singular_label: model.singular_label, description: model.description };
    const current = models.find(entry => entry.type_key === model.key);
    const descriptors = { string: "text", integer: "number", boolean: "boolean" };
    const compiled = Object.fromEntries(Object.entries(model.fields).map(([name, type]) => [
      name,
      {
        type: descriptors[type],
        required: true,
        ...(name === "bedrooms" && type === "integer" ? { min: 0, max: 30, label: "Bedrooms" } : {}),
        ...(name === "location" && type === "string" ? { min: 1, max: 200, label: "Location" } : {}),
      },
    ]));
    const supports = Object.keys(compiled).length ? {
      custom_fields: { schema: "kujo.cms.custom-fields/v1", fields: compiled },
    } : {};
    add("model", model.key, current,
      matches(current, expected) && same(metadata(current.supports_json), supports),
      () => "/v1/content-types", () => ({ ...expected, supports }));
  }
  for (const taxonomy of value.taxonomies) {
    const expected = { taxonomy_key: taxonomy.key, label: taxonomy.label };
    const current = taxonomies.find(item => item.taxonomy_key === taxonomy.key);
    add("taxonomy", taxonomy.key, current, matches(current, expected), () => "/v1/taxonomies", () => expected);
    const terms = current ? await list(request, `/v1/taxonomies/${current.id}/terms`) : [];
    for (const term of taxonomy.terms) {
      const found = terms.find(item => item.slug === term.slug);
      add("term", `${taxonomy.key}/${term.slug}`, found, matches(found, term) && !Number(found.parent_id),
        () => `/v1/taxonomies/${lookup.get(`taxonomy:${taxonomy.key}`).id}/terms`, () => term);
    }
  }
  for (const item of value.media) {
    const candidates = media.filter(current => metadata(current.meta_json)?.sha256 === item.sha256);
    const candidate = candidates[0];
    const bytes = assets.get(item.key);
    add("media", item.key, candidate, candidates.length === 1 && candidate.alt_text === item.alt && safeMediaUrl(candidate.storage_path),
      () => "/v1/media/upload", () => ({ filename: item.file, alt_text: item.alt, data_base64: bytes.toString("base64") }));
  }
  const currentEntries = [];
  for (let start = 0; start < value.entries.length; start += 4) {
    const batch = await Promise.allSettled(value.entries.slice(start, start + 4).map(async entry => {
      const summary = await request(`/v1/entries/by-slug/${entry.type}/${entry.slug}`, { missing: true });
      if (!summary) return null;
      if (!Number.isSafeInteger(summary.id) || summary.id < 1) throw new Error("Invalid CMS entry resource ID");
      const current = await request(`/v1/entries/${summary.id}`);
      if (current?.id !== summary.id || current.content_type_key !== entry.type || current.slug !== entry.slug ||
          !Array.isArray(current.terms)) {
        throw new Error(`CMS entry changed during preview for ${entry.type}/${entry.slug}`);
      }
      return current;
    }));
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      currentEntries.push(result.value);
    }
  }
  for (const [index, entry] of value.entries.entries()) {
    const position = `${entry.type}/${entry.slug}`;
    const current = currentEntries[index];
    const expected = { content_type_key: entry.type, slug: entry.slug, title: entry.title,
      excerpt: entry.excerpt, body: entry.body, author_id: entry.author, status: "published" };
    function entryPayload() {
      const terms = entry.terms.map(term => lookup.get(`term:${term}`)?.id);
      const cover = entry.cover && lookup.get(`media:${entry.cover}`);
      const meta = { ...entry.meta, blueprint: value.id };
      const model = value.models.find(item => item.key === entry.type);
      if (model && Object.keys(model.fields).length) {
        meta.custom_fields = Object.fromEntries(Object.keys(model.fields).map(name => [name, entry.meta[name]]));
      }
      if (cover) {
        meta.cover_image = cover.storage_path;
        meta.cover_alt = cover.alt_text;
      }
      return { ...expected, meta, term_ids: terms };
    }
    const planned = entryPayload();
    const currentTerms = (current?.terms ?? []).map(item => Number(item.id)).sort((a, b) => a - b);
    const termIds = planned.term_ids.map(Number).sort((a, b) => a - b);
    const identical = matches(current, expected) && same(metadata(current.meta_json), planned.meta) &&
      same(currentTerms, termIds) && (!entry.cover || Boolean(planned.meta.cover_image));
    add("entry", position, current, identical, () => "/v1/entries", entryPayload);
  }
  for (const menu of value.menus) {
    const expected = { menu_key: menu.key, name: menu.name, location: menu.location };
    const current = menus.find(item => item.menu_key === menu.key);
    const competing = menus.some(item => item.location === menu.location && item.menu_key !== menu.key);
    add("menu", menu.key, current, matches(current, expected), () => "/v1/menus", () => expected,
      competing ? "conflict" : null);
    const items = current ? await list(request, `/v1/menus/${current.id}/items`) : [];
    menu.items.forEach((item, position) => {
      const existing = items.filter(row => row.url === item.url || Number(row.position) === position);
      const found = existing[0];
      const expectedItem = { ...item, position, target: "_self" };
      add("menu_item", `${menu.key}${item.url}`, found,
        existing.length === 1 && matches(found, expectedItem) && !Number(found.parent_id),
        () => `/v1/menus/${lookup.get(`menu:${menu.key}`).id}/items`, () => expectedItem);
    });
  }
  const blocked = rows.some(row => row.state === "conflict") || missingEnvironment.length > 0 ||
    dependencies.some(item => item.required && item.status !== "active");
  return { summary: { id: value.id, version: value.version, dependencies, missingEnvironment, rows, blocked }, operations, lookup };
}

export async function applyBlueprint(input, request, env = process.env) {
  const plan = await planBlueprint(input, request, env);
  if (plan.summary.blocked) return { ...plan.summary, applied: [] };
  const applied = [];
  for (const operation of plan.operations) {
    try {
      const path = operation.path();
      const payload = operation.payload();
      const replay = `blueprint-${createHash("sha256").update(JSON.stringify(stable([path, payload]))).digest("hex")}`;
      const result = await request(path, { payload, replay });
      if (!Number.isSafeInteger(result?.id) || result.id < 1) throw new Error("CMS create receipt has no resource identifier");
      applied.push({ ref: operation.ref, id: result.id });
      if (operation.ref.startsWith("media:") && !safeMediaUrl(result.storage_path)) {
        throw new Error("CMS create receipt has an invalid media URL");
      }
      plan.lookup.set(operation.ref, result);
    } catch (error) {
      return { ...plan.summary, blocked: true, applied, failedRef: operation.ref, error: error.message };
    }
  }
  let final;
  try {
    final = await planBlueprint(input, request, env);
  } catch (error) {
    return { ...plan.summary, blocked: true, applied, error: `Could not verify import: ${error.message}` };
  }
  if (final.summary.blocked || final.operations.length) {
    return { ...final.summary, blocked: true, applied, error: "CMS state changed during import. Run preview again." };
  }
  return { ...final.summary, applied };
}
