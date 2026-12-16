import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { byline, cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, publicLink, searchForm, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const standardNav = [{ label: "The Magazine", url: "/" }, { label: "Issues", url: "/issues" }, { label: "Archive", url: "/archive" }];

function layout(context, page) {
  const { menus, pathname, settings } = context;
  const subscribe = publicLink(settings.newsletter_url);
  const navigation = subscribe && !menus.header.some((item) => publicLink(item.url) === subscribe)
    ? [...(menus.header.length ? menus.header : standardNav), { label: "Subscribe", url: subscribe }] : menus.header;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="mast">
    <a class="logo" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Main navigation">${menu(navigation, standardNav, pathname)}</nav>
  </header>
  <main id="main" tabindex="-1">${page.body}</main>
  <footer class="footer"><a class="logo" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Footer">${menu(menus.footer, [{ label: "Issues", url: "/issues" }, { label: "RSS", url: "/rss.xml" }], pathname)}</nav>
  </footer></body></html>`;
}

function linked(entry) {
  return `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
}

function card(entry) {
  return `<article class="essay-card">${cover(entry, 'loading="lazy"')}
  <h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p>${byline(entry)}</article>`;
}

function cards(entries) {
  return entries.length ? `<div class="essay-grid">${entries.map(card).join("")}</div>` : '<p class="empty">There are no published stories in this collection.</p>';
}

function latestIssue(issue) {
  if (!issue) return "";
  const label = metadata(issue.meta_json).edition;
  return `<aside class="current-issue">${label ? `<span>${h(label)}</span>` : ""}
    <a href="${entryPath(issue)}">${h(issue.title)}</a></aside>`;
}

function featuredAuthors(profiles) {
  if (!profiles.length) return "";
  return `<section class="contributors"><h2>Contributors</h2><ul>${profiles.map((author) => `<li>
    <a href="/author/${h(author.slug.slice(7))}">${h(author.title)}</a><p>${h(author.excerpt)}</p>
  </li>`).join("")}</ul></section>`;
}

async function home(context) {
  const { cms, settings } = context;
  const [stories, issues, pages] = await Promise.all([
    cms.list("article", { count: 16 }), cms.list("issue", { count: 12 }), cms.list("page", { count: 24 }),
  ]);
  const issue = issues.items.find((item) => item.slug === settings.current_issue) || issues.items[0];
  const lead = stories.items.find((story) => metadata(story.meta_json).featured === true) || stories.items[0];
  const recent = stories.items.filter((entry) => entry.id !== lead?.id).slice(0, 6);
  const profiles = pages.items.filter((page) => page.slug.startsWith("author-") && metadata(page.meta_json).featured_author === true);
  const feature = lead ? `<article class="cover-story">${cover(lead, 'fetchpriority="high"')}
    <div class="cover-copy"><span>Cover story</span><h2>${linked(lead)}</h2><p>${h(lead.excerpt)}</p>${byline(lead)}</div>
    </article>` : '<p class="empty">Stories will appear as they are published.</p>';
  return { body: `<header class="issue-heading"><div><h1>${h(settings.site_title)}</h1>
    <p>${h(settings.site_description)}</p></div>${latestIssue(issue)}</header>
    ${feature}
    <section class="story-section"><div class="section-head"><h2>Recent stories</h2><a href="/archive">Browse archive →</a></div>${cards(recent)}</section>
    ${featuredAuthors(profiles)}` };
}

function categoryLinks(terms) {
  return terms.length ? `<nav class="categories" aria-label="Story categories"><ul>${terms.map((term) =>
    `<li><a href="/category/${encodeURIComponent(term.slug)}">${h(term.name)}</a></li>`).join("")}</ul></nav>` : "";
}

async function archive(context, { category, author, issue } = {}) {
  const { cms, pathname, searchParams, settings } = context;
  const categories = await cms.terms("category");
  const matchingCategory = category && categories.find((item) => item.slug === category);
  if (category && !matchingCategory) return null;
  const query = (searchParams.get("q") || "").trim().slice(0, 200);
  const feed = await cms.recent("article", { terms: Boolean(category), author });
  const profile = author && await cms.entry("page", `author-${author}`);
  if (author && !profile && !feed.items.length) return null;
  const result = feed.items.filter((entry) => {
    if (matchingCategory && !entry.terms?.some((term) => Number(term.id) === Number(matchingCategory.id))) return false;
    if (issue && metadata(entry.meta_json).editorial_issue !== issue.slug) return false;
    return !query || `${entry.title} ${entry.excerpt}`.toLowerCase().includes(query.toLowerCase());
  });
  const slice = paginate(result, searchParams.get("page"), settings.page_size);
  const title = issue?.title || profile?.title || matchingCategory?.name || author || "Story archive";
  return {
    ...(issue ? seo(issue, "") : {}), title, ...(query && { robots: "noindex,follow" }),
    body: `<header class="interior-head"><h1>${h(title)}</h1>
    ${profile ? paragraphs(profile.body) : issue ? `<p>${h(issue.excerpt)}</p>` : ""}
    ${pathname === "/archive" ? searchForm(query) + categoryLinks(categories) : ""}</header>
    ${issue ? cover(issue) + `<div class="issue-intro">${paragraphs(issue.body)}</div><h2 class="list-heading">In this issue</h2>` : ""}
    ${!issue ? '<h2 class="visually-hidden">Stories</h2>' : ""}${cards(slice.items)}${pager(slice, pathname, query)}
    ${feed.truncated ? '<p class="notice">This view covers the latest 200 articles.</p>' : ""}`,
  };
}

async function issues(context) {
  const { items } = await context.cms.list("issue", { count: 100 });
  return { title: "Issues", body: `<header class="interior-head"><h1>Issues</h1></header>
    ${items.length ? `<ol class="issues">${items.map((issue) => `<li>${cover(issue, 'loading="lazy"')}
    <div>${metadata(issue.meta_json).edition ? `<span>${h(metadata(issue.meta_json).edition)}</span>` : ""}<h2>${linked(issue)}</h2><p>${h(issue.excerpt)}</p></div></li>`).join("")}</ol>`
    : '<p class="empty">No issues have been published.</p>'}` };
}

async function single(context, type, slug) {
  const entry = await context.cms.entry(type, slug);
  if (!entry) return null;
  const meta = metadata(entry.meta_json);
  const issue = type === "article" && slugPattern.test(meta.editorial_issue || "") && await context.cms.entry("issue", meta.editorial_issue);
  return { ...seo(entry, type === "article" ? "Article" : ""), body: `<article class="reader">
    <header>${issue ? latestIssue(issue) : ""}<h1>${h(entry.title)}</h1>${entry.excerpt ? `<p class="deck">${h(entry.excerpt)}</p>` : ""}
    ${type === "article" ? byline(entry) : ""}</header>${cover(entry, 'fetchpriority="high"')}
    <div class="prose">${paragraphs(entry.body)}</div>
    ${type === "article" ? '<a class="return" href="/archive">← Story archive</a>' : ""}</article>` };
}

async function page(context) {
  const { pathname, cms } = context;
  if (pathname === "/") return home(context);
  if (pathname === "/archive") return archive(context);
  if (pathname === "/issues") return issues(context);
  const [, type, slug] = pathname.split("/");
  if (!type || !slugPattern.test(slug || "") || pathname !== `/${type}/${slug}`) return null;
  if (type === "article" || type === "page") return single(context, type, slug);
  if (type === "category") return archive(context, { category: slug });
  if (type === "author") return archive(context, { author: slug });
  if (type === "issue") {
    const issue = await cms.entry("issue", slug);
    return issue && archive(context, { issue });
  }
  return null;
}

const missing = () => ({ title: "Missing page", body: '<div class="interior-head"><h1>Page not found</h1><p>This address does not lead to a published story.</p><a href="/issues">Browse the issues →</a></div>' });
const unavailable = () => ({ title: "Magazine unavailable", body: '<div class="interior-head"><h1>The magazine is temporarily unavailable</h1><p>Try again shortly to load the latest issue.</p><a href="/">Return to the magazine</a></div>' });

export const theme = { manifest, layout, page, missing, unavailable };
