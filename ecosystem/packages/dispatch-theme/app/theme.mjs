import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { byline, cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, published, searchForm, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const primary = [{ label: "Front Page", url: "/" }, { label: "Sections", url: "/sections" }, { label: "Search", url: "/archive" }];

function linked(entry) {
  return `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
}

function layout(context, page) {
  const { menus, pathname, settings } = context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-head"><div class="site-head-inner">
    <a class="masthead" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Primary navigation">${menu(menus.header, primary, pathname)}</nav>
  </div></header>
  <main id="main" tabindex="-1">${page.body}</main>
  <footer class="site-foot"><strong>${h(settings.site_title)}</strong>
  <nav aria-label="Footer">${menu(menus.footer, [{ label: "Browse sections", url: "/sections" }, { label: "Article feed", url: "/rss.xml" }], pathname)}</nav></footer>
  </body></html>`;
}

function selectTerm(entry, categories) {
  return categories.find((category) => entry.terms?.some((term) => Number(term.id) === Number(category.id)));
}

function sectionLink(entry, terms) {
  const term = selectTerm(entry, terms);
  return term ? `<a class="section-link" href="/category/${encodeURIComponent(term.slug)}">${h(term.name)}</a>` : "";
}

function smallStories(entries, categories) {
  return entries.length ? `<ol class="stories">${entries.map((entry) => `<li><article>
    ${sectionLink(entry, categories)}<h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p>${published(entry)}
  </article></li>`).join("")}</ol>` : '<p class="empty">No published updates in this view.</p>';
}

function sectionsMarkup(categories) {
  return categories.length ? `<nav class="section-nav" aria-label="Sections"><ul>${categories.map((term) =>
    `<li><a href="/category/${encodeURIComponent(term.slug)}">${h(term.name)}</a></li>`).join("")}</ul></nav>` : "";
}

async function front(context) {
  const { cms, settings } = context;
  const [feed, categories] = await Promise.all([cms.list("article", { count: 30, terms: true }), cms.terms("category")]);
  const breaking = settings.show_breaking && feed.items.find((entry) => metadata(entry.meta_json).breaking === true);
  const top = feed.items.find((entry) => metadata(entry.meta_json).featured === true) || feed.items[0];
  const headlines = feed.items.filter((entry) => entry.id !== top?.id).slice(0, 4);
  const sections = categories.map((category) => ({
    category,
    articles: feed.items.filter((entry) => entry.terms?.some((term) => Number(term.id) === Number(category.id))).slice(0, 3),
  })).filter((section) => section.articles.length);
  const hero = top ? `<article class="lead">${cover(top, 'fetchpriority="high"')}
    ${sectionLink(top, categories)}<h2>${linked(top)}</h2><p>${h(top.excerpt)}</p>${byline(top)}
    </article>` : '<div class="empty">News is published here as it comes in.</div>';
  return { body: `<div class="front-index">${sectionsMarkup(categories)}<p>${h(settings.site_description)}</p></div>
    ${breaking ? `<aside class="breaking"><strong>Breaking</strong>${linked(breaking)}</aside>` : ""}
    <h1 class="front-title">Front page</h1>
    <section class="lead-grid" aria-label="Top news">
      ${hero}<aside class="bulletin"><h2>Latest dispatches</h2>${smallStories(headlines, categories)}
        <a class="archive-link" href="/archive">Browse all news →</a></aside>
    </section>
    ${sections.length ? `<div class="front-sections">${sections.map(({ category, articles }) => `<section>
      <header><h2>${h(category.name)}</h2><a href="/category/${encodeURIComponent(category.slug)}">All ${h(category.name)}</a></header>
      ${smallStories(articles, categories)}</section>`).join("")}</div>` : ""}` };
}

async function archive(context, options = {}) {
  const { cms, searchParams, settings, pathname } = context;
  const [feed, categories, author] = await Promise.all([
    cms.recent("article", { terms: true, author: options.author }),
    cms.terms("category"),
    options.author ? cms.entry("page", `author-${options.author}`) : null,
  ]);
  const term = options.category && categories.find((item) => item.slug === options.category);
  if ((options.category && !term) || (options.author && !author && !feed.items.length)) return null;
  const query = (searchParams.get("q") || "").trim().slice(0, 200);
  const entries = feed.items.filter((entry) =>
    (!term || entry.terms?.some((t) => Number(t.id) === Number(term.id))) &&
    (!query || `${entry.title} ${entry.excerpt}`.toLowerCase().includes(query.toLowerCase())));
  const sliced = paginate(entries, searchParams.get("page"), settings.page_size);
  const title = term?.name || author?.title || options.author || "News archive";
  return { title, robots: query ? "noindex,follow" : "", body: `<header class="interior">
    <h1>${h(title)}</h1>${author ? paragraphs(author.body) : ""}
    ${pathname === "/archive" ? searchForm(query, "Search the news archive") : ""}${sectionsMarkup(categories)}
    </header><section class="story-list"><h2>${query ? "Search results" : "Latest articles"}</h2>
    ${smallStories(sliced.items, categories)}${pager(sliced, pathname, query)}
    ${feed.truncated ? '<p class="notice">Results include the latest 200 articles in this view.</p>' : ""}</section>` };
}

async function sections(context) {
  const terms = await context.cms.terms("category");
  return { title: "News sections", body: `<header class="interior"><h1>News sections</h1></header>${
    terms.length ? `<ul class="section-directory">${terms.map((term) => `<li><a href="/category/${encodeURIComponent(term.slug)}"><span>${h(term.name)}</span><span aria-hidden="true">→</span></a>${
    term.description ? `<p>${h(term.description)}</p>` : ""
    }</li>`).join("")}</ul>` : '<p class="empty">News sections will appear once configured.</p>'
  }` };
}

async function story(context, type, slug) {
  const { cms } = context;
  const [entry, categories] = await Promise.all([cms.entry(type, slug, type === "article"), type === "article" ? cms.terms("category") : []]);
  if (!entry) return null;
  const category = selectTerm(entry, categories);
  const similar = category ? await cms.list("article", { count: 36, terms: true }) : { items: [] };
  const related = similar.items.filter((item) => item.id !== entry.id && selectTerm(item, categories)?.id === category?.id).slice(0, 3);
  return { ...seo(entry, type === "article" ? "NewsArticle" : ""), body: `<article class="reader">
    <header>${sectionLink(entry, categories)}<h1>${h(entry.title)}</h1>${entry.excerpt ? `<p class="deck">${h(entry.excerpt)}</p>` : ""}
      ${type === "article" ? byline(entry) : ""}</header>
    ${cover(entry, 'fetchpriority="high"')}
    <div class="reader-grid"><div class="prose">${paragraphs(entry.body)}</div>
      ${related.length ? `<aside class="related"><h2>Also in ${h(category.name)}</h2>${smallStories(related, categories)}</aside>` : ""}</div>
    </article>` };
}

async function page(context) {
  const { pathname } = context;
  if (pathname === "/") return front(context);
  if (pathname === "/archive") return archive(context);
  if (pathname === "/sections") return sections(context);
  const [, type, slug] = pathname.split("/");
  if (!type || !slugPattern.test(slug || "") || pathname !== `/${type}/${slug}`) return null;
  if (type === "article" || type === "page") return story(context, type, slug);
  if (type === "category") return archive(context, { category: slug });
  if (type === "author") return archive(context, { author: slug });
  return null;
}

const missing = () => ({ title: "Story not found", body: '<section class="interior"><h1>Story not found</h1><p>That address does not lead to a published story.</p><a href="/archive">Search the news archive →</a></section>' });
const unavailable = () => ({ title: "News feed unavailable", body: '<section class="interior"><h1>News feed unavailable</h1><p>We could not load the latest news. Try again shortly.</p><a href="/">Return to the front page</a></section>' });

export const theme = { manifest, layout, page, missing, unavailable };
