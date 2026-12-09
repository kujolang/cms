import { metadata, publicLink } from "./cms.mjs";

const escaped = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const h = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => escaped[char]);
const labels = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

export function date(value) {
  if (!value) return null;
  const timestamp = /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : value;
  const parsed = new Date(typeof timestamp === "number" && timestamp < 1e12 ? timestamp * 1000 : timestamp);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function published(entry) {
  const source = date(entry.published_at);
  return source ? `<time datetime="${source.toISOString()}">${labels.format(source)}</time>` : "";
}

export const entryPath = (entry) => `/${encodeURIComponent(entry.content_type_key)}/${encodeURIComponent(entry.slug)}`;
export const paragraphs = (raw) => String(raw || "").trim().split(/\r?\n[ \t]*\r?\n/).filter(Boolean)
  .map((part) => `<p>${h(part).replace(/\r?\n/g, "<br>")}</p>`).join("\n");

export function cover(entry, extraAttributes = "") {
  const meta = metadata(entry.meta_json);
  const photo = publicLink(meta.cover_image);
  return photo ? `<figure><img src="${h(photo)}" alt="${h(meta.cover_alt)}" ${extraAttributes}>${
    meta.cover_credit ? `<figcaption>${h(meta.cover_credit)}</figcaption>` : ""
  }</figure>` : "";
}

export function byline(entry) {
  const meta = metadata(entry.meta_json);
  const key = entry.author_id;
  const name = meta.author_name || key;
  const author = key && key !== "system" && name
    ? `<a href="/author/${encodeURIComponent(key)}">${h(name)}</a>` : "";
  return `<p class="byline">${author}${published(entry)}</p>`;
}

export function menu(items, fallback, pathname) {
  const entries = (items?.length ? items : fallback).filter((item) => publicLink(item.url));
  const groups = Map.groupBy(entries, (item) => {
    if (item.parent_id && entries.some((parent) => Number(parent.id) === Number(item.parent_id))) return Number(item.parent_id);
    return 0;
  });
  function branch(parent, depth) {
    if (depth > 6) return "";
    return (groups.get(parent) || []).map((item) => {
      const children = item.id ? branch(Number(item.id), depth + 1) : "";
      const current = item.url === pathname ? ' aria-current="page"' : "";
      return `<li><a href="${h(publicLink(item.url))}"${current}>${h(item.label)}</a>${children ? `<ul>${children}</ul>` : ""}</li>`;
    }).join("");
  }
  return `<ul>${branch(0, 0)}</ul>`;
}

export function seo(entry, type) {
  const meta = metadata(entry.meta_json);
  const supplied = meta.seo || {};
  const publishedAt = date(entry.published_at);
  const updatedAt = date(entry.updated_at);
  const image = publicLink(supplied.og_image_url) || publicLink(meta.cover_image);
  return {
    title: typeof supplied.title === "string" ? supplied.title : entry.title,
    description: typeof supplied.description === "string" ? supplied.description : entry.excerpt,
    canonical: publicLink(supplied.canonical_url)?.startsWith("https://") ? supplied.canonical_url : undefined,
    image, robots: supplied.noindex === true ? "noindex,follow" : "",
    structured: type ? {
      "@context": "https://schema.org", "@type": type, headline: entry.title,
      ...(publishedAt && { datePublished: publishedAt.toISOString() }),
      ...(updatedAt && { dateModified: updatedAt.toISOString() }),
      ...(meta.author_name && { author: { "@type": "Person", name: meta.author_name } }),
    } : undefined,
  };
}

export function head(context, page) {
  const { settings, siteOrigin, pathname, webmcp } = context;
  const title = page.title && page.title !== settings.site_title
    ? `${page.title} · ${settings.site_title}` : settings.site_title;
  const canonical = page.canonical || new URL(pathname, siteOrigin).href;
  const description = page.description || settings.site_description;
  const image = page.image && new URL(page.image, siteOrigin).href;
  const data = page.structured && JSON.stringify({ ...page.structured, url: canonical, ...(image && { image }) }).replaceAll("<", "\\u003c");
  return `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${h(title)}</title><meta name="description" content="${h(description)}"><link rel="canonical" href="${h(canonical)}">
  ${page.robots ? `<meta name="robots" content="${h(page.robots)}">` : ""}
  <meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(description)}">
  <meta property="og:url" content="${h(canonical)}"><meta property="og:type" content="${data ? "article" : "website"}">
  ${image ? `<meta property="og:image" content="${h(image)}">` : ""}
  ${data ? `<script type="application/ld+json">${data}</script>` : ""}
  <link rel="stylesheet" href="/assets/theme.css"><link rel="alternate" type="application/rss+xml" href="/rss.xml">
  ${webmcp ? '<link rel="alternate" type="application/json" title="WebMCP discovery" href="/.well-known/kujo-webmcp.json"><script src="/assets/js/kujo-webmcp.js" data-kujo-webmcp data-kujo-webmcp-api="/v1/webmcp/" defer></script>' : ""}`;
}

export function searchForm(query, placeholder = "Search articles") {
  return `<form role="search" action="/archive"><label for="query">${h(placeholder)}</label>
  <div class="search"><input id="query" name="q" type="search" value="${h(query)}" maxlength="200"><button>Search</button></div></form>`;
}

export function paginate(items, requested, perPage) {
  const page = /^[1-9]\d{0,2}$/.test(requested || "") ? Number(requested) : 1;
  const offset = (page - 1) * perPage;
  return { page, more: offset + perPage < items.length, items: items.slice(offset, offset + perPage) };
}

export function pager(result, pathname, query = "") {
  function url(page) {
    const data = new URLSearchParams();
    if (page > 1) data.set("page", String(page));
    if (query) data.set("q", query);
    return h(`${pathname}${data.size ? `?${data}` : ""}`);
  }
  if (result.page === 1 && !result.more) return "";
  return `<nav aria-label="Results pages" class="pager">${result.page > 1 ? `<a href="${url(result.page - 1)}">← Newer</a>` : ""}
    ${result.more ? `<a href="${url(result.page + 1)}">Older →</a>` : ""}</nav>`;
}

export function photoCaption(image) {
  return `<figure><img src="${h(publicLink(image.src))}" alt="${h(image.alt)}" loading="lazy">${image.caption ? `<figcaption>${h(image.caption)}</figcaption>` : ""}</figure>`;
}
