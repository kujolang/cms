import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, publicLink, published, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const catalog = {
  "/features": { type: "feature", title: "Features" },
  "/integrations": { type: "integration", title: "Integrations" },
  "/use-cases": { type: "use_case", title: "Use cases" },
  "/pricing": { type: "plan", title: "Pricing" },
  "/changelog": { type: "article", title: "Changelog" },
  "/faq": { type: "faq", title: "Frequently asked questions" },
};
const nav = Object.entries(catalog).slice(0, 5).map(([url, { title }]) => ({ label: title, url }));
const cta = (settings, variant = "cta") => {
  const href = publicLink(settings.cta_url);
  return href ? `<a class="${variant}" href="${h(href)}">${h(settings.cta_label)} <span aria-hidden="true">↗</span></a>` : "";
};
const linked = (entry) => `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
const stringList = (items) => Array.isArray(items) ? items.filter((item) => typeof item === "string" && item.trim()).slice(0, 16) : [];

function layout(context, page) {
  const { settings, menus, pathname } = context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body>
    <a class="skip" href="#main">Skip to content</a>
    <header class="mast"><div class="width"><a class="brand" href="/"><i aria-hidden="true"></i>${h(settings.site_title)}</a>
      <nav aria-label="Primary">${menu(menus.header, nav, pathname)}</nav>${cta(settings, "cta mast-cta")}</div></header>
    <main id="main" tabindex="-1">${page.body}</main>
    <footer class="foot width"><a class="brand" href="/"><i aria-hidden="true"></i>${h(settings.site_title)}</a>
      <nav aria-label="Footer">${menu(menus.footer, [{ label: "FAQs", url: "/faq" }, { label: "Changelog", url: "/changelog" }, { label: "Feed", url: "/rss.xml" }], pathname)}</nav>
    </footer></body></html>`;
}

function teasers(items, { style = "tiles", heading = "h3" } = {}) {
  return items.length ? `<ul class="${style}">${items.map((entry) => `<li><${heading}>${linked(entry)}</${heading}>
    <p>${h(entry.excerpt)}</p>${style === "updates" ? published(entry) : ""}</li>`).join("")}</ul>`
    : '<p class="empty">No published entries are available yet.</p>';
}

function pricing(plans, settings) {
  return plans.length ? `<ul class="plans">${plans.map((entry) => {
    const data = metadata(entry.meta_json);
    const benefits = stringList(data.perks);
    const href = publicLink(data.cta_url) || publicLink(settings.cta_url);
    return `<li><h3>${linked(entry)}</h3>${typeof data.price_label === "string" ? `<p class="price">${h(data.price_label)}</p>` : ""}
      <p>${h(entry.excerpt)}</p>${benefits.length ? `<ul class="perks">${benefits.map((benefit) => `<li>${h(benefit)}</li>`).join("")}</ul>` : ""}
      ${href ? `<a class="cta" href="${h(href)}">${h(data.cta_label || settings.cta_label)}</a>` : ""}</li>`;
  }).join("")}</ul>` : '<p class="empty">Pricing will appear when plans are published.</p>';
}

function faqs(entries) {
  return entries.length ? `<div class="faqs">${entries.map((entry) => `<details>
    <summary>${h(entry.title)}</summary>${paragraphs(entry.body || entry.excerpt)}</details>`).join("")}</div>`
    : '<p class="empty">No questions have been published.</p>';
}

async function home(context) {
  const { cms, settings } = context;
  const [features, useCases, intro] = await Promise.all([
    cms.list("feature", { count: 5 }), cms.list("use_case", { count: 3 }), cms.entry("page", "launchpad-home"),
  ]);
  const [integrations, plans] = await Promise.all([
    cms.list("integration", { count: 6 }), cms.list("plan", { count: 3 }),
  ]);
  const [updates, questions] = await Promise.all([
    cms.list("article", { count: 4 }), cms.list("faq", { count: 5, fields: "id,content_type_key,title,slug,status,excerpt,body" }),
  ]);
  return { body: `<section class="hero"><div class="hero-inner width">
      <div><h1>${h(intro?.title || settings.site_title)}</h1><p>${h(intro?.excerpt || settings.site_description)}</p>
      <div class="hero-actions">${cta(settings)}<a class="secondary" href="/features">Explore features →</a></div></div>
      ${intro ? cover(intro, 'fetchpriority="high"') : ""}</div></section>
    <section class="width segment"><div class="section-title"><h2>Product capabilities</h2><a href="/features">Explore all →</a></div>${teasers(features.items)}</section>
    <section class="case-panel"><div class="width segment"><div class="section-title"><h2>Use cases</h2><a href="/use-cases">All use cases →</a></div>${teasers(useCases.items, { style: "use-cases" })}</div></section>
    <section class="width segment"><div class="section-title"><h2>Integrations</h2><a href="/integrations">Integration directory →</a></div>${teasers(integrations.items, { style: "integrations" })}</section>
    <section class="width segment"><div class="section-title"><h2>Pricing</h2><a href="/pricing">Compare plans →</a></div>${pricing(plans.items, settings)}</section>
    <section class="width segment split"><div><h2>Changelog</h2>${teasers(updates.items, { style: "updates" })}</div><div><h2>Questions</h2>${faqs(questions.items)}</div></section>` };
}

async function listing(context, { title, type }) {
  const { cms, pathname, searchParams, settings, siteOrigin } = context;
  const feed = await cms.recent(type, type === "faq" ? { fields: "id,content_type_key,title,slug,status,excerpt,body" } : {});
  const results = paginate(feed.items, searchParams.get("page"), settings.page_size);
  const rendered = type === "plan" ? pricing(results.items, settings) : type === "faq" ? faqs(results.items) : teasers(results.items, {
    style: type === "article" ? "updates" : type === "integration" ? "integrations" : "tiles",
  });
  return { title, ...(results.page > 1 && { canonical: new URL(`${pathname}?page=${results.page}`, siteOrigin).href }),
    body: `<section class="width listing"><h1>${h(title)}</h1>${rendered}${pager(results, pathname)}${
      feed.truncated ? '<p class="empty">This view contains up to 200 entries.</p>' : ""
    }</section>` };
}

async function single(context, type, slug) {
  const entry = await context.cms.entry(type, slug);
  if (!entry) return null;
  const data = metadata(entry.meta_json);
  return { ...seo(entry, type === "article" ? "Article" : ""), body: `<article class="width details">
    <header><h1>${h(entry.title)}</h1>${entry.excerpt ? `<p class="deck">${h(entry.excerpt)}</p>` : ""}
      ${type === "article" ? published(entry) : ""}</header>${cover(entry)}
    ${type === "plan" && data.price_label ? `<p class="plan-price">${h(data.price_label)}</p>` : ""}
    <div class="prose">${paragraphs(entry.body)}</div>${type === "page" || type === "faq" ? "" : cta(context.settings)}
  </article>` };
}

async function page(context) {
  if (context.pathname === "/") return home(context);
  if (Object.hasOwn(catalog, context.pathname)) return listing(context, catalog[context.pathname]);
  const [, type, slug] = context.pathname.split("/");
  if (!manifest.content_types.includes(type) || !slugPattern.test(slug || "") || context.pathname !== `/${type}/${slug}`) return null;
  return single(context, type, slug);
}

const missing = () => ({ title: "Page not found", body: '<div class="width listing"><h1>Page not found</h1><p>Check the address or return to the product site.</p><a class="cta" href="/">Return home</a></div>' });
const unavailable = () => ({ title: "Website temporarily unavailable", body: '<div class="width listing"><h1>Website temporarily unavailable</h1><p>Try again shortly to load product information.</p><a class="cta" href="/">Retry loading the site</a></div>' });

export const theme = { manifest, layout, page, missing, unavailable };
