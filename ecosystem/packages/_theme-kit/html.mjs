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

const domainTypes = new Map(Object.entries({
  album: "MusicAlbum",
  article: "Article",
  book: "Book",
  case_study: "CreativeWork",
  class_session: "Event",
  community_event: "Event",
  course: "Course",
  discussion: "DiscussionForumPosting",
  document: "TechArticle",
  episode: "PodcastEpisode",
  event: "Event",
  impact_report: "Report",
  issue: "PublicationIssue",
  lesson: "LearningResource",
  menu_item: "MenuItem",
  patient_resource: "CreativeWork",
  practice_area: "Service",
  product: "Product",
  product_listing: "Product",
  project: "CreativeWork",
  property: "RealEstateListing",
  release_note: "TechArticle",
  resource: "CreativeWork",
  service: "Service",
  show: "PodcastSeries",
  track: "MusicRecording",
}));
const articleTypes = new Set(["Article", "NewsArticle", "TechArticle", "DiscussionForumPosting"]);
const restrictedFields = ["members_only", "requires_membership", "member_thread", "requires_enrollment"];
const plain = (value) => typeof value === "string" ? value.trim() : "";

function structuredEntry(entry, meta, type) {
  const title = plain(entry.title);
  if (!type || !title || entry.status !== "published" || restrictedFields.some((key) => meta[key] === true)) return;
  const description = plain(entry.excerpt);
  const record = { "@context": "https://schema.org", "@type": type, name: title, ...(description && { description }) };

  if (type === "Event") {
    const session = entry.content_type_key === "class_session";
    const value = session ? meta.session_start : meta.event_start;
    const start = (typeof value === "string" || typeof value === "number") && date(value);
    if (!start) return;
    const place = plain(session ? meta.studio : meta.venue) || (!session && plain(meta.room));
    return { ...record, startDate: start.toISOString(), ...(place && { location: { "@type": "Place", name: place } }) };
  }

  if (articleTypes.has(type)) {
    const publishedAt = date(entry.published_at);
    const updatedAt = date(entry.updated_at);
    const authorName = plain(meta.author_name);
    return {
      ...record, headline: title,
      ...(publishedAt && { datePublished: publishedAt.toISOString() }),
      ...(updatedAt && { dateModified: updatedAt.toISOString() }),
      ...(authorName && { author: { "@type": "Person", name: authorName } }),
    };
  }

  return record;
}

export function seo(entry, type) {
  const meta = metadata(entry.meta_json);
  const supplied = meta.seo || {};
  const image = publicLink(supplied.og_image_url) || publicLink(meta.cover_image);
  const structured = supplied.noindex === true ? undefined : structuredEntry(entry, meta, type || domainTypes.get(entry.content_type_key));
  const audio = structured && ["PodcastEpisode", "MusicRecording"].includes(structured["@type"]) && publicLink(meta.audio_url);
  return {
    title: typeof supplied.title === "string" ? supplied.title : entry.title,
    description: typeof supplied.description === "string" ? supplied.description : entry.excerpt,
    canonical: publicLink(supplied.canonical_url)?.startsWith("https://") ? supplied.canonical_url : undefined,
    image, robots: supplied.noindex === true ? "noindex,follow" : "",
    structured, audio,
  };
}

export function head(context, page) {
  const { settings, siteOrigin, pathname, webmcp } = context;
  const title = page.title && page.title !== settings.site_title
    ? `${page.title} · ${settings.site_title}` : settings.site_title;
  const canonical = page.canonical || new URL(pathname, siteOrigin).href;
  const description = page.description || settings.site_description;
  const image = page.image && new URL(page.image, siteOrigin).href;
  const structured = !page.robots?.split(/[\s,]+/u).includes("noindex") && page.structured;
  const article = structured && articleTypes.has(structured["@type"]);
  const audio = page.audio && { "@type": "AudioObject", contentUrl: new URL(page.audio, siteOrigin).href };
  const data = structured && JSON.stringify({
    ...structured, url: canonical, ...(article && { mainEntityOfPage: canonical }), ...(image && { image }),
    ...(audio && (structured["@type"] === "MusicRecording" ? { audio } : { associatedMedia: audio })),
  }).replaceAll("<", "\\u003c");
  return `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${h(title)}</title><meta name="description" content="${h(description)}"><link rel="canonical" href="${h(canonical)}">
  ${page.robots ? `<meta name="robots" content="${h(page.robots)}">` : ""}
  <meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(description)}">
  <meta property="og:url" content="${h(canonical)}"><meta property="og:type" content="${article ? "article" : "website"}">
  ${image ? `<meta property="og:image" content="${h(image)}">` : ""}
  ${data ? `<script type="application/ld+json">${data}</script>` : ""}
  <link rel="stylesheet" href="/assets/theme.css">${page.blocks ? '<link rel="stylesheet" href="/assets/kujo-blocks.css">' : ""}<link rel="alternate" type="application/rss+xml" href="/rss.xml">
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
