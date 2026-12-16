import { documentLanguage, pageBlocks } from "./presentation.mjs";
import { jsonObject, slugPattern } from "./cms.mjs";

const encoded = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => encoded[char]);
}

function trustedLink(value, rootOnly = false) {
  if (typeof value !== "string" || value.length > 2048 || /[\\\u0000-\u0020\u007f]/u.test(value)) return "";
  if (value.startsWith("/") && !value.startsWith("//") && !rootOnly) return value;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // Ignore invalid URLs from editable CMS fields.
  }
  return "";
}

export function dateFrom(value) {
  if (!value) return null;
  const timestamp = /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : value;
  const parsed = new Date(typeof timestamp === "number" && timestamp < 1e12 ? timestamp * 1000 : timestamp);
  return !Number.isNaN(parsed.getTime()) ? parsed : null;
}

const labelDate = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

function stamp(value) {
  const date = dateFrom(value);
  return date ? `<time datetime="${date.toISOString()}">${labelDate.format(date)}</time>` : "";
}

function pathFor(entry) {
  return `/${entry.content_type_key === "page" ? "page" : "article"}/${encodeURIComponent(entry.slug)}`;
}

function renderMenu(items, fallback, pathname) {
  const valid = items.filter((item) => trustedLink(item.url) && item.label);
  if (!valid.length) return fallback.map(({ label, url }) => menuItem({ label, url }, pathname)).join("");
  const byParent = new Map();
  const knownIds = new Set(valid.map((item) => Number(item.id)));
  for (const item of valid) {
    const key = knownIds.has(Number(item.parent_id)) ? Number(item.parent_id) : 0;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(item);
  }
  function group(parent, depth) {
    if (depth > 6) return "";
    return (byParent.get(parent) || []).map((item) =>
      menuItem(item, pathname, group(Number(item.id), depth + 1))).join("");
  }
  return group(0, 0);
}

function menuItem(item, pathname, children = "") {
  return `<li><a href="${escape(trustedLink(item.url))}"${item.url === pathname ? ' aria-current="page"' : ""}
    ${item.target === "_blank" ? ' target="_blank" rel="noopener noreferrer"' : ""}>${escape(item.label)}</a>${
    children ? `<ul class="submenu">${children}</ul>` : ""}</li>`;
}

const defaultHeader = [{ label: "Home", url: "/" }, { label: "Archive", url: "/archive" }];
const defaultFooter = [{ label: "Archive", url: "/archive" }, { label: "RSS feed", url: "/rss.xml" }];
const safeJson = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");

function layout(context, body, { title, description, canonical, image, structured, robots } = {}) {
  const { settings, menus, pathname, siteOrigin, webmcp } = context;
  const siteTitle = settings.site_title;
  const docTitle = title && title !== siteTitle ? `${title} · ${siteTitle}` : siteTitle;
  const summary = description || settings.site_description;
  const canonicalUrl = trustedLink(canonical, true) || new URL(pathname, siteOrigin).href;
  return `<!doctype html>
<html ${documentLanguage(context.settings)}>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="/assets/kujo-blocks.css">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(docTitle)}</title>
  <meta name="description" content="${escape(summary)}">
  ${robots ? `<meta name="robots" content="${escape(robots)}">` : ""}
  <link rel="canonical" href="${escape(canonicalUrl)}">
  <link rel="alternate" type="application/rss+xml" title="${escape(siteTitle)}" href="/rss.xml">
  <meta property="og:title" content="${escape(docTitle)}">
  <meta property="og:description" content="${escape(summary)}">
  <meta property="og:url" content="${escape(canonicalUrl)}">
  <meta property="og:type" content="${structured ? "article" : "website"}">
  ${image ? `<meta property="og:image" content="${escape(new URL(image, siteOrigin).href)}">` : ""}
  <link rel="stylesheet" href="/assets/journal.css">
  ${webmcp ? `<link rel="alternate" type="application/json" title="WebMCP discovery" href="/.well-known/kujo-webmcp.json">
  <script src="/assets/js/kujo-webmcp.js" data-kujo-webmcp data-kujo-webmcp-api="/v1/webmcp/" defer></script>` : ""}
  ${structured ? `<script type="application/ld+json">${safeJson({ ...structured, url: canonicalUrl, mainEntityOfPage: canonicalUrl })}</script>` : ""}
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <a class="masthead" href="/">${escape(siteTitle)}<span aria-hidden="true">.</span></a>
    <nav aria-label="Primary"><ul>${renderMenu(menus.header, defaultHeader, pathname)}</ul></nav>
  </header>
  <main id="main" tabindex="-1">${body}</main>
  <footer class="site-footer">
    <span class="footer-title">${escape(siteTitle)}</span>
    <nav aria-label="Footer"><ul>${renderMenu(menus.footer, defaultFooter, pathname)}</ul></nav>
  </footer>
</body>
</html>`;
}

function entryInformation(entry) {
  const meta = jsonObject(entry.meta_json);
  const authorKey = entry.author_id && entry.author_id !== "system" ? String(entry.author_id) : "";
  return {
    meta,
    seo: meta.seo && typeof meta.seo === "object" ? meta.seo : {},
    authorKey,
    authorName: typeof meta.author_name === "string" && meta.author_name ? meta.author_name : authorKey,
    photo: trustedLink(meta.cover_image),
  };
}

function credit(entry, authorKey, authorName) {
  const author = slugPattern.test(authorKey)
    ? `<a href="/author/${encodeURIComponent(authorKey)}">${escape(authorName)}</a>`
    : escape(authorName);
  return `<p class="credit">${stamp(entry.published_at)}${author ? `<span>${author}</span>` : ""}</p>`;
}

function rows(entries) {
  return `<ol class="archive-list">${entries.map((entry) => `<li>
    <div class="row-date">${stamp(entry.published_at)}</div>
    <div class="row-story">
      <h3><a href="${pathFor(entry)}">${escape(entry.title)}</a></h3>
      ${entry.excerpt ? `<p>${escape(entry.excerpt)}</p>` : ""}
    </div>
    <a class="row-arrow" href="${pathFor(entry)}" aria-label="${escape(`Read ${entry.title}`)}">↗</a>
  </li>`).join("")}</ol>`;
}

export function home(context, entries) {
  const [lead, ...recent] = entries;
  const intro = `<div class="intro"><h1>${escape(context.settings.site_title)}</h1>
    <p>${escape(context.settings.site_description)}</p></div>`;
  if (!lead) return layout(context, `${intro}<p class="empty">New essays will appear here when published.</p>`);
  const { meta, photo, authorKey, authorName } = entryInformation(lead);
  const featured = `<section class="lead${photo ? "" : " lead-text"}" aria-label="Latest essay">
    <div class="lead-copy">
      ${credit(lead, authorKey, authorName)}
      <h2><a href="${pathFor(lead)}">${escape(lead.title)}</a></h2>
      <p class="lead-summary">${escape(lead.excerpt)}</p>
      <a class="text-link" href="${pathFor(lead)}">Read the essay <span aria-hidden="true">↗</span></a>
    </div>
    ${photo ? `<figure><img src="${escape(photo)}" alt="${escape(meta.cover_alt)}" fetchpriority="high"></figure>` : ""}
  </section>`;
  const feed = recent.length ? `<section class="archive-section">
    <div class="section-heading"><h2>Recent writing</h2><a class="text-link" href="/archive">Full archive <span aria-hidden="true">↗</span></a></div>
    ${rows(recent)}
  </section>` : "";
  return layout(context, `${intro}${featured}${feed}`);
}

function termLinks(groups, availableIds) {
  return groups.map(({ key, terms }) => {
    const visible = availableIds ? terms.filter((term) => availableIds.has(Number(term.id))) : terms;
    if (!visible.length) return "";
    const links = visible.map((term) =>
      `<li><a href="/${escape(key)}/${encodeURIComponent(term.slug)}">${escape(term.name)}</a></li>`).join("");
    return `<div class="terms"><h2>${key === "tag" ? "Tags" : "Categories"}</h2><ul>${links}</ul></div>`;
  }).join("");
}

function prose(body) {
  return String(body || "").trim().split(/\r?\n[ \t]*\r?\n/).filter(Boolean).map((block) =>
    `<p>${escape(block).replaceAll("\n", "<br>")}</p>`).join("");
}

export function archive(context, entries, { title = "Archive", intro, q = "", page = 1, more, groups = [], truncated } = {}) {
  function pageLink(target) {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (target > 1) query.set("page", String(target));
    return query.size ? `?${escape(query.toString())}` : escape(context.pathname);
  }
  const search = context.pathname === "/archive" ? `<form action="/archive" role="search">
    <label for="q">Search essays</label><div class="search-input"><input id="q" name="q" type="search" value="${escape(q)}" maxlength="200">
    <button type="submit">Search</button></div></form>` : "";
  const pager = page > 1 || more ? `<nav class="pagination" aria-label="Archive pages">
    ${page > 1 ? `<a href="${pageLink(page - 1)}">← Newer</a>` : ""}
    ${more ? `<a href="${pageLink(page + 1)}">Older →</a>` : ""}</nav>` : "";
  return layout(context, `<header class="page-title"><h1>${escape(title)}</h1>
    ${intro ? `<div class="prose">${prose(intro)}</div>` : ""}${search}${termLinks(groups)}</header>
    <section class="archive-section"><h2 class="sr-only">Essays</h2>
    ${entries.length ? rows(entries) : '<p class="empty">No essays found.</p>'}
    ${truncated ? '<p class="notice">This filter covers the latest 1,000 essays.</p>' : ""}${pager}</section>`, {
    title, description: intro, robots: q ? "noindex,follow" : "",
    canonical: page > 1 ? new URL(pageLink(page).replaceAll("&amp;", "&"), new URL(context.pathname, context.siteOrigin)).href : undefined,
  });
}

export function detail(context, entry, groups) {
  const { authorKey, authorName, meta, seo, photo } = entryInformation(entry);
  const isArticle = entry.content_type_key === "article";
  const published = dateFrom(entry.published_at);
  const structured = isArticle && seo.noindex !== true ? {
    "@context": "https://schema.org", "@type": "BlogPosting", headline: entry.title,
    ...(entry.excerpt && { description: entry.excerpt }),
    ...(published && { datePublished: published.toISOString() }),
    ...(authorName && { author: { "@type": "Person", name: authorName } }),
    ...(photo && { image: new URL(photo, context.siteOrigin).href }),
  } : null;
  return layout(context, `<article class="reader">
    <header class="reader-header">${isArticle ? credit(entry, authorKey, authorName) : ""}<h1>${escape(entry.title)}</h1>
    ${entry.excerpt ? `<p class="deck">${escape(entry.excerpt)}</p>` : ""}</header>
    ${photo ? `<figure><img src="${escape(photo)}" alt="${escape(meta.cover_alt)}"></figure>` : ""}
    <div class="prose">${(!isArticle && pageBlocks(meta)) || prose(entry.body)}</div>
    ${isArticle ? `<footer class="story-footer">${termLinks(groups, new Set((entry.terms || []).map((term) => Number(term.id))))}
    <a class="text-link" href="/archive">← Back to the archive</a></footer>` : ""}</article>`, {
    title: typeof seo.title === "string" ? seo.title : entry.title,
    description: typeof seo.description === "string" ? seo.description : entry.excerpt,
    canonical: seo.canonical_url, image: trustedLink(seo.og_image_url) || photo, structured,
    robots: seo.noindex === true ? "noindex,follow" : "",
  });
}

export function failure(context, status) {
  const unavailable = status === 503;
  const title = unavailable ? "Journal is temporarily unavailable" : "Page not found";
  return layout(context, `<div class="page-title failure"><h1>${title}</h1>
    <p>${unavailable ? "The content service is taking longer than expected. Please try again shortly." : "This address does not lead to a published page."}</p>
    <a class="text-link" href="/">Return home <span aria-hidden="true">↗</span></a></div>`, {
    title, robots: "noindex,follow",
  });
}
