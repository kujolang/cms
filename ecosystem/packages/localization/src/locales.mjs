export class LocalizationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const keyPattern = /^[a-z0-9][a-z0-9_-]{0,79}$/u;
export const slugPattern = /^[a-z0-9][a-z0-9-]{0,159}$/u;
const prefixPattern = /^[a-z][a-z0-9-]{0,23}$/u;
const schema = "kujo.cms.localization/v1";
const rtlScripts = new Set(["Adlm", "Arab", "Hebr", "Mand", "Nkoo", "Rohg", "Samr", "Syrc", "Thaa"]);

export function localesFrom(input) {
  if (!input || !Array.isArray(input.locales) || !input.locales.length || input.locales.length > 24) {
    throw new Error("Configure between one and 24 locales.");
  }
  const definitions = new Map();
  const tags = new Set();
  for (const row of input.locales) {
    if (!row || typeof row.tag !== "string" || !/^[a-z0-9-]{2,35}$/iu.test(row.tag) ||
        typeof row.label !== "string" || !row.label.trim() || row.label.length > 80 ||
        typeof row.prefix !== "string" || !prefixPattern.test(row.prefix) || definitions.has(row.prefix) ||
        (row.dir !== undefined && !["ltr", "rtl"].includes(row.dir)) ||
        (row.menu_key !== undefined && (typeof row.menu_key !== "string" || !keyPattern.test(row.menu_key)))) {
      throw new Error("Invalid locale definition.");
    }
    const language = new Intl.Locale(row.tag);
    const tag = language.baseName;
    const inferredDirection = rtlScripts.has(language.maximize().script) ? "rtl" : "ltr";
    if (tags.has(tag)) throw new Error("Locale language tags must be unique.");
    tags.add(tag);
    definitions.set(row.prefix, { prefix: row.prefix, tag, label: row.label.trim(),
      fallback: row.fallback ?? null, menu_key: row.menu_key ?? null, dir: row.dir ?? inferredDirection });
  }
  if (!definitions.has(input.default)) throw new Error("Default locale must be configured.");
  const xDefault = Object.hasOwn(input, "x_default") ? input.x_default : input.default;
  if (xDefault !== null && !definitions.has(xDefault)) throw new Error("The x-default locale must be configured or null.");
  for (const locale of definitions.values()) {
    const seen = new Set([locale.prefix]);
    let cursor = locale.fallback;
    while (cursor !== null) {
      if (!definitions.has(cursor) || seen.has(cursor)) throw new Error("Invalid or cyclic locale fallback.");
      seen.add(cursor);
      cursor = definitions.get(cursor).fallback;
    }
  }
  return { default: input.default, xDefault, definitions };
}

function metadata(row) {
  if (typeof row.meta_json !== "string" || row.meta_json.length > 128 * 1024) return {};
  try { return JSON.parse(row.meta_json) ?? {}; } catch { return {}; }
}

function translationSettings(row, meta, options) {
  const settings = meta.localization;
  return settings?.schema === schema && options.definitions.has(settings.locale) &&
    typeof settings.group === "string" && keyPattern.test(settings.group) &&
    typeof row.content_type_key === "string" && keyPattern.test(row.content_type_key) &&
    typeof row.slug === "string" && slugPattern.test(row.slug) &&
    typeof row.title === "string" && row.title.trim() ? settings : null;
}

export function editorialCandidates(rows, group, options) {
  const candidates = new Map();
  for (const row of rows) {
    const link = translationSettings(row, metadata(row), options);
    if (link?.group !== group) continue;
    const entries = candidates.get(link.locale) ?? [];
    entries.push(row);
    candidates.set(link.locale, entries);
  }
  return candidates;
}

export function editorialState(row, assignment) {
  if (row?.status === "published") return "published";
  if (row?.status !== "draft") return "unavailable";
  if (assignment?.review_verified !== true || assignment.entry_id !== row.id || !row.updated_at ||
      assignment.cms_version !== String(row.updated_at)) return "draft";
  if (assignment.stage === "review_requested") return "in_review";
  if (assignment.stage === "approved") return "approved";
  return "draft";
}
const groupKey = (type, group) => type + "/" + group;
const routeKey = (locale, type, slug) => locale + "/" + type + "/" + slug;
const routePath = (locale, type, slug) => "/lang/" + routeKey(locale, type, slug);

export function buildProjection(rows, options, site) {
  const candidates = new Map();
  const paths = new Map();
  let rejected = 0;
  for (const row of rows) {
    if (row.status !== "published") continue;
    const meta = metadata(row);
    if (meta.localization === undefined) continue;
    const settings = translationSettings(row, meta, options);
    if (!settings) { rejected += 1; continue; }
    const type = row.content_type_key;
    const path = routePath(settings.locale, type, row.slug);
    const item = { locale: settings.locale, group: settings.group, type, slug: row.slug,
      title: row.title.slice(0, 500), path, url: site + path,
      indexable: meta.seo?.noindex !== true };
    const key = groupKey(type, settings.group);
    const group = candidates.get(key) ?? new Map();
    if (!group.has(settings.locale)) group.set(settings.locale, []);
    group.get(settings.locale).push(item);
    candidates.set(key, group);
    const pathKey = routeKey(item.locale, type, item.slug);
    paths.set(pathKey, (paths.get(pathKey) ?? 0) + 1);
  }
  const routes = new Map();
  const groups = new Map();
  for (const [key, candidate] of candidates) {
    const group = new Map();
    for (const [locale, items] of candidate) {
      const item = items[0];
      const pathKey = routeKey(locale, item.type, item.slug);
      if (items.length !== 1 || paths.get(pathKey) !== 1) { rejected += items.length; continue; }
      group.set(locale, item);
      routes.set(pathKey, item);
    }
    if (group.size) groups.set(key, group);
  }
  return { groups, routes, rejected };
}

export function describe(group, locale, options, { exact = false } = {}) {
  if (!group) throw new LocalizationError(404, "Published translation group was not found.");
  if (!options.definitions.has(locale)) throw new LocalizationError(400, "Unknown locale.");
  if (exact && !group.has(locale)) throw new LocalizationError(404, "The requested translation is unavailable.");
  let selected = locale;
  while (selected !== null && !group.has(selected)) selected = options.definitions.get(selected).fallback;
  if (selected === null) throw new LocalizationError(404, "Published translation is unavailable for that locale.");
  const translation = group.get(selected);
  const languages = [...options.definitions.values()];
  const switches = languages.filter((item) => group.has(item.prefix)).map((item) => ({
    locale: item.prefix, hreflang: item.tag, label: item.label, path: group.get(item.prefix).path,
  }));
  const alternates = switches.filter((item) => translation.indexable && group.get(item.locale).indexable).map((item) => ({
    hreflang: item.hreflang, href: group.get(item.locale).url,
  }));
  const primary = group.get(options.xDefault);
  if (translation.indexable && primary?.indexable) alternates.push({ hreflang: "x-default", href: primary.url });
  return { requested_locale: locale, resolved_locale: selected, fallback: selected !== locale,
    canonical: translation.url, translation, switches, alternates,
    status: languages.map((item) => ({ locale: item.prefix, state: group.has(item.prefix) ? "published" : "unavailable" })) };
}

export function navigation(locale, options) {
  if (!options.definitions.has(locale)) throw new LocalizationError(400, "Unknown locale.");
  let selected = locale;
  while (selected && !options.definitions.get(selected).menu_key) selected = options.definitions.get(selected).fallback;
  return { requested_locale: locale, resolved_locale: selected,
    menu_key: selected ? options.definitions.get(selected).menu_key : null };
}

export const escapeXml = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&apos;");

export function sitemap(projection, options) {
  const urls = [];
  for (const group of projection.groups.values()) {
    for (const item of group.values()) {
      if (!item.indexable) continue;
      const { alternates } = describe(group, item.locale, options);
      const links = alternates.map(({ hreflang, href }) =>
        '<xhtml:link rel="alternate" hreflang="' + escapeXml(hreflang) + '" href="' + escapeXml(href) + '"/>').join("");
      urls.push({ url: item.url, markup: "<url><loc>" + escapeXml(item.url) + "</loc>" + links + "</url>" });
    }
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">' +
    urls.sort((left, right) => left.url < right.url ? -1 : left.url === right.url ? 0 : 1).map(row => row.markup).join("") + "</urlset>\n";
}
