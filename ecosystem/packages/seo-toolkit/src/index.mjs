import { discoveryPath, menuLinks, sitemapLinks } from "./discovery.mjs";

const stopWords = new Set(["the", "this", "that", "and", "for", "with", "from", "your", "you", "about", "into", "are", "was", "will", "can", "our"]);
const slug = /^[a-z0-9][a-z0-9_-]{0,127}$/u;
const publicPath = /^\/(?:article|articles|page|pages)\/[a-z0-9_-]+\/?$/u;
const localizedPath = /^\/lang\/[a-z][a-z0-9-]{0,23}\/(?:article|articles|page|pages)\/[a-z0-9-]{1,160}$/u;
const localizedVariant = /^\/lang\/[a-z][a-z0-9-]{0,23}\/([a-z0-9][a-z0-9_-]{0,79})\/([a-z0-9][a-z0-9-]{0,159})$/u;
const searchKey = text => text.normalize("NFC").toLowerCase().normalize("NFC");
const word = text => new Set((searchKey(text).match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [])
  .filter(item => !stopWords.has(item) && /(?:[\p{L}\p{N}]\p{M}*){3}/u.test(item)));
const normalPath = path => path.replace(/\/$/u, "") || "/";

function parseOrigin(value) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new TypeError("Use an HTTPS origin or loopback HTTP origin");
  }
  return url.origin;
}

function auditRow(raw, site, localizedPaths, preserveLinkPaths) {
  if (raw?.status !== "published" || !slug.test(raw.slug ?? "") || !slug.test(raw.content_type_key ?? "")) return null;
  const plain = value => typeof value === "string" ? value.trim().slice(0, 16000) : "";
  let metadata;
  try { metadata = typeof raw.meta_json === "string" ? JSON.parse(raw.meta_json) : {}; }
  catch { metadata = {}; }
  if (metadata?.seo?.noindex === true) return null;
  let localized;
  if (localizedPaths && metadata?.localization !== undefined) {
    if (metadata.localization?.schema !== "kujo.cms.localization/v1") return null;
    localized = localizedPaths.get(raw.content_type_key + "/" + raw.slug);
    if (!localized?.startsWith("/lang/" + metadata.localization?.locale + "/")) return null;
  }
  const url = new URL(localized ?? `/${raw.content_type_key}/${raw.slug}`, site);
  const title = plain(raw.title);
  const seoTitle = plain(metadata?.seo?.title);
  const seoDescription = plain(metadata?.seo?.description);
  const { links, bounded } = internalLinks(plain(raw.body), site, url, preserveLinkPaths);
  return {
    path: url.pathname, canonicalPath: normalPath(url.pathname), title, seoTitle, seoDescription, body: plain(raw.body),
    excerpt: plain(raw.excerpt), links, linkedPaths: new Set(links.map(normalPath)),
    linkSourceTruncated: bounded || (typeof raw.body === "string" && raw.body.trim().length > 16000),
  };
}

function internalLinks(body, site, pageUrl, preserveLinkPaths) {
  const links = new Set();
  const matched = body.matchAll(/(?<!!)\[[^\]\n]{1,240}\]\(<?([^\s)>]{1,2048})>?(?:\s+"[^"\r\n]*")?\)|<a\s[^>]{0,240}?href=["']([^"'\s]{1,2048})["']/giu);
  for (const match of matched) {
    const source = match[1] ?? match[2];
    if (source.startsWith("#") || source.startsWith("//") || source.includes("\\")) continue;
    let url;
    try { url = new URL(source, pageUrl); } catch { continue; }
    if (url.origin === site && !url.username && !url.password && !url.search) links.add(preserveLinkPaths ? url.pathname : normalPath(url.pathname));
    if (links.size > 50) return { links: [...links].slice(0, 50).sort(), bounded: true };
  }
  return { links: [...links].sort(), bounded: false };
}

const issueText = {
  missing_title: "Write a unique title for search results.",
  long_title: "Shorten the metadata title to its distinguishing words.",
  missing_description: "Summarize what this page offers in the metadata description.",
  long_description: "Move the most useful sentence to the front and shorten the metadata description.",
  duplicate_title: "Distinguish the metadata title from the other pages that use it.",
  duplicate_description: "Give this page its own metadata description.",
  thin_copy: "Add specific information that supports this page's purpose.",
  orphan: "The audited content and enabled navigation checks found no links to this page. Consider adding a relevant link.",
};

export function auditEntries(entries, publicOrigin, { truncated = false, localizedPaths, navPaths = [], preserveLinkPaths = false } = {}) {
  if (!Array.isArray(entries) || entries.length > 200) throw new TypeError("Audit accepts up to 200 entries");
  const site = parseOrigin(publicOrigin);
  const records = entries.map(item => auditRow(item, site, localizedPaths, preserveLinkPaths)).filter(Boolean);
  const byPath = new Map(records.map(record => [record.canonicalPath, record]));
  if (byPath.size !== records.length) throw new Error("CMS pages changed during collection; run the audit again");
  const inbound = new Set(navPaths.map(normalPath));
  for (const record of records) {
    for (const link of record.linkedPaths) if (link !== record.canonicalPath) inbound.add(link);
  }
  const titles = new Map();
  const descriptions = new Map();
  const linkSourcesTruncated = records.filter(record => record.linkSourceTruncated).length;
  for (const record of records) {
    const label = searchKey(record.seoTitle || record.title);
    titles.set(label, (titles.get(label) ?? 0) + 1);
    const description = searchKey(record.seoDescription).replace(/\s+/gu, " ");
    if (description) descriptions.set(description, (descriptions.get(description) ?? 0) + 1);
  }
  const words = new Map(records.map(item => [item.path, word([item.title, item.excerpt].join(" "))]));
  return {
    audited: records.length,
    truncated,
    link_sources_truncated: linkSourcesTruncated,
    pages: records.map(record => {
      const issues = [];
      if (!record.seoTitle) issues.push("missing_title");
      else if (record.seoTitle.length > 65) issues.push("long_title");
      if (!record.seoDescription) issues.push("missing_description");
      else if (record.seoDescription.length > 170) issues.push("long_description");
      if (titles.get(searchKey(record.seoTitle || record.title)) > 1) issues.push("duplicate_title");
      if (record.body.trim().split(/\s+/u).filter(Boolean).length < 40) issues.push("thin_copy");
      if ((descriptions.get(searchKey(record.seoDescription).replace(/\s+/gu, " ")) ?? 0) > 1) issues.push("duplicate_description");
      if (!inbound.has(record.canonicalPath) && !truncated && !linkSourcesTruncated) issues.push("orphan");
      const ownWords = words.get(record.path);
      const suggested = [];
      for (const item of records) {
        if (item === record || record.linkedPaths.has(item.canonicalPath)) continue;
        const shared = [];
        for (const term of words.get(item.path)) if (ownWords.has(term)) shared.push(term);
        if (shared.length >= 2) suggested.push({ path: item.path, title: item.title, shared_terms: shared.sort() });
      }
      suggested.sort((a, b) => b.shared_terms.length - a.shared_terms.length || a.path.localeCompare(b.path));
      return {
        path: record.path,
        recommendations: issues.map(code => ({ code, advice: issueText[code] })),
        suggestions: suggested.slice(0, 5),
        unchecked_links: record.links.filter(path => !byPath.has(normalPath(path))),
      };
    }),
  };
}

async function readResponse(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing CMS response body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 4 * 1024 * 1024) {
        throw new Error("SEO audit response exceeds 4 MiB");
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  return JSON.parse(text + decoder.decode());
}

async function seoPaths(base, site, signal, fetcher) {
  const projection = await fetcher(base + "/v1/seo/variants", { credentials: "omit", redirect: "error", signal });
  if (!projection.ok) {
    void projection.body?.cancel().catch(() => {});
    throw new Error(`Localization SEO projection returned HTTP ${projection.status}`);
  }
  const { schema, variants } = await readResponse(projection);
  if (schema !== "kujo.cms.localization.seo/v1" || !Array.isArray(variants) || variants.length > 1000) {
    throw new Error("Invalid Localization SEO projection");
  }
  const paths = new Map();
  for (const variant of variants) {
    const matched = typeof variant?.path === "string" && localizedVariant.exec(variant.path);
    if (!matched || matched[1] !== variant.type || matched[2] !== variant.slug || variant.canonical !== site + variant.path) {
      throw new Error("Invalid localized canonical URL for this site");
    }
    const key = variant.type + "/" + variant.slug;
    if (paths.has(key)) throw new Error("Duplicate localized canonical route for a CMS entry");
    paths.set(key, variant.path);
  }
  return paths;
}

export async function auditSite({ cmsOrigin, siteOrigin, localizationOrigin, probe = false, discovery = false, maxEntries = 200, fetcher = fetch }) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 200) throw new TypeError("Set maxEntries from 1 to 200");
  const cms = parseOrigin(cmsOrigin);
  const site = parseOrigin(siteOrigin);
  const entries = [];
  let total = 0;
  let unstable = false;
  const signal = AbortSignal.timeout(15000);
  for (let offset = 0; offset < maxEntries; offset += 25) {
    const limit = Math.min(25, maxEntries - offset);
    const query = new URLSearchParams({ status: "published", sort_by: "id", sort_dir: "asc", limit: String(limit), offset: String(offset) });
    const response = await fetcher(cms + "/v1/entries?" + query, { credentials: "omit", redirect: "error", signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`CMS content listing returned HTTP ${response.status}`);
    }
    const { ok, data } = await readResponse(response);
    if (ok !== true || !Array.isArray(data?.items) || data.items.length > limit || !Number.isSafeInteger(data.total) || data.total < 0) {
      throw new Error("Invalid public CMS content listing");
    }
    entries.push(...data.items);
    unstable ||= (offset > 0 && total !== data.total) || entries.length > data.total;
    total = Math.max(total, data.total);
    if (data.items.length < limit || entries.length >= total) break;
  }
  const localizedPaths = localizationOrigin === undefined ? undefined : await seoPaths(parseOrigin(localizationOrigin), site, signal, fetcher);
  const [navigation, sitemap] = discovery ? await Promise.all([
    menuLinks(cms, site, signal, fetcher), sitemapLinks(site, signal, fetcher),
  ]) : [null, null];
  const report = auditEntries(entries, site, { truncated: unstable || entries.length < total, localizedPaths,
    navPaths: navigation?.paths, preserveLinkPaths: discovery });
  report.entry_coverage = { limit: maxEntries, collected: entries.length, reported_total: total, stable: !unstable };
  if (discovery) {
    const known = new Set(report.pages.map(page => normalPath(page.path)));
    const indexed = new Set([...sitemap.paths].map(normalPath));
    report.discovery = {
      navigation: { available: navigation.available, paths: navigation.paths, truncated: navigation.truncated,
        unchecked_links: navigation.paths.filter(path => !known.has(normalPath(path))) },
      sitemap: { available: sitemap.available, documents: sitemap.documents, paths_found: sitemap.paths.size,
        truncated: sitemap.truncated,
        missing_audited_paths: !sitemap.truncated ? [...known].filter(path => !indexed.has(path)) : [] },
    };
    if (navigation.truncated) {
      for (const page of report.pages) page.recommendations = page.recommendations.filter(issue => issue.code !== "orphan");
    }
  }
  if (!probe) return report;
  const links = report.pages.flatMap(page => page.unchecked_links);
  const eligible = [...new Set([...(report.discovery?.navigation.unchecked_links ?? []), ...links])]
    .filter(path => discovery ? discoveryPath(path, site) === path :
      publicPath.test(path) || localizedPaths && localizedPath.test(path));
  const candidates = eligible.slice(0, 30);
  const results = new Map();
  for (let offset = 0; offset < candidates.length; offset += 5) {
    const batch = candidates.slice(offset, offset + 5);
    await Promise.all(batch.map(async path => {
      try {
        const response = await fetcher(site + path, { method: "HEAD", credentials: "omit", redirect: "manual", signal });
        void response.body?.cancel().catch(() => {});
        results.set(path, response.status);
      } catch { results.set(path, null); }
    }));
  }
  const isRedirect = status => [301, 302, 303, 307, 308].includes(status);
  const isMissing = status => [404, 410].includes(status);
  const isReachable = status => status >= 200 && status < 300;
  function annotate(item) {
    return {
      ...item, broken_links: item.unchecked_links.filter(path => isMissing(results.get(path))),
      redirected_links: item.unchecked_links.filter(path => isRedirect(results.get(path))),
      unchecked_links: item.unchecked_links.filter(path => !isReachable(results.get(path)) && !isMissing(results.get(path))),
    };
  }
  if (report.discovery) report.discovery.navigation = annotate(report.discovery.navigation);
  return { ...report, probe_coverage: { eligible: eligible.length, attempted: candidates.length,
    unavailable: [...results.values()].filter(status => !isReachable(status) && !isRedirect(status) && !isMissing(status)).length, truncated: candidates.length < eligible.length },
    pages: report.pages.map(annotate) };
}

export function renderMetadata(template, values) {
  if (!template || typeof template !== "object" || Array.isArray(template) ||
      Object.keys(template).some(key => !["title", "description"].includes(key))) throw new TypeError("Unknown metadata template field");
  const result = {};
  for (const [field, maximum] of [["title", 160], ["description", 320]]) {
    const pattern = template[field];
    if (typeof pattern !== "string" || pattern.length > maximum || !pattern.trim()) throw new TypeError(`Invalid ${field} template`);
    const content = pattern.replace(/\{([^{}]+)\}/gu, (_, name) => {
      if (!["title","excerpt","site","section"].includes(name) || typeof values?.[name] !== "string") {
        throw new TypeError(`Unknown metadata token ${name}`);
      }
      return values[name].replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
    }).trim();
    if (!content || content.length > maximum || /[{}\u0000-\u001f\u007f]/u.test(content)) throw new TypeError(`Invalid rendered ${field}`);
    result[field] = content;
  }
  return result;
}
