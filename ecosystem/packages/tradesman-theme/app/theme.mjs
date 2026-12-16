import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, photoCaption, publicLink, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const collections = {
  "/services": { type: "service", title: "Services" },
  "/service-areas": { type: "service_area", title: "Service areas" },
  "/projects": { type: "project", title: "Recent projects" },
  "/testimonials": { type: "review", title: "What customers say" },
};
const defaultNav = Object.entries(collections).slice(0, 3).map(([url, { title }]) => ({ label: title, url }));

function phoneLink(phone) {
  if (typeof phone !== "string" || !/^\+?[\d ().-]{7,32}$/u.test(phone)) return "";
  const digits = phone.replace(/[^0-9+]/g, "");
  return /^\+?\d{7,15}$/u.test(digits) ? `<a class="phone" href="tel:${digits}">${h(phone)}</a>` : "";
}

function cta(url, label, style = "button") {
  const href = publicLink(url);
  return href ? `<a class="${style}" href="${h(href)}">${h(label)}</a>` : "";
}

function layout(context, page) {
  const { pathname, menus, settings } = context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body><a class="skip" href="#main">Skip to content</a>
  <header class="mast"><div class="width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Main navigation">${menu(menus.header, defaultNav, pathname)}</nav>${phoneLink(settings.service_phone)}</div></header>
  <main id="main" tabindex="-1">${page.body}</main>
  <footer class="foot"><div class="width"><strong>${h(settings.site_title)}</strong><nav aria-label="Footer">${menu(menus.footer, [
    { label: "Service areas", url: "/service-areas" }, { label: "Testimonials", url: "/testimonials" }
  ], pathname)}</nav>${phoneLink(settings.service_phone)}</div></footer></body></html>`;
}

function link(entry) {
  return `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
}

function cards(items, type) {
  if (!items.length) return '<p class="empty">There is nothing published in this section yet.</p>';
  if (type === "review") return `<ul class="reviews">${items.map((entry) => {
    const author = metadata(entry.meta_json).reviewer_name;
    return `<li><blockquote><p>${h(entry.excerpt || entry.title)}</p></blockquote>${author ? `<p>${h(author)}</p>` : ""}</li>`;
  }).join("")}</ul>`;
  return `<ul class="${type === "service_area" ? "towns" : "cards"}">${items.map((entry) => `<li>${
    type === "project" ? cover(entry, 'loading="lazy"') : ""}<div><h3>${link(entry)}</h3><p>${h(entry.excerpt)}</p></div></li>`).join("")}</ul>`;
}

function section(title, url, entries, type) {
  return `<section class="width segment"><div class="section-title"><h2>${h(title)}</h2><a href="${url}">View all →</a></div>${cards(entries, type)}</section>`;
}

async function home(context) {
  const { cms, settings } = context;
  const [services, areas, projects, reviews, intro] = await Promise.all([
    cms.list("service", { count: 6 }), cms.list("service_area", { count: 9 }), cms.list("project", { count: 3 }),
    cms.list("review", { count: 3 }), cms.entry("page", "tradesman-home"),
  ]);
  return { body: `<section class="hero"><div class="width hero-inner"><div>
    <h1>${h(intro?.title || settings.site_title)}</h1><p>${h(intro?.excerpt || settings.site_description)}</p>
    <div class="actions">${cta(settings.quote_url, "Request a quote")}${cta(settings.booking_url, "Book a visit", "secondary")}</div>
    </div>${intro ? cover(intro, 'fetchpriority="high"') : ""}</div></section>
    ${settings.service_phone ? `<div class="service-line"><div class="width"><strong>Urgent service inquiries</strong>${phoneLink(settings.service_phone)}</div></div>` : ""}
    ${section("What we fix", "/services", services.items, "service")}
    ${section("Where we work", "/service-areas", areas.items, "service_area")}
    ${section("Recent work", "/projects", projects.items, "project")}
    ${section("Customer feedback", "/testimonials", reviews.items, "review")}` };
}

async function listing(context, { title, type }) {
  const { cms, pathname, searchParams, settings } = context;
  const { items, truncated } = await cms.recent(type);
  const current = paginate(items, searchParams.get("page"), settings.page_size);
  return { title, body: `<section class="width listing"><h1>${h(title)}</h1>
    <h2 class="sr-only">All ${h(title)}</h2>${cards(current.items, type)}${pager(current, pathname)}
    ${truncated ? '<p class="empty">This view covers the latest 200 entries.</p>' : ""}</section>` };
}

async function detail(context, type, slug) {
  const { cms, settings, pathname } = context;
  const entry = await cms.entry(type, slug);
  if (!entry) return null;
  const meta = metadata(entry.meta_json);
  const images = Array.isArray(meta.gallery) ? meta.gallery.filter((image) =>
    image && publicLink(image.src) && typeof image.alt === "string").slice(0, 18) : [];
  const contact = type !== "page" || meta.show_service_contact === true;
  return { ...seo(entry, ""), body: `<article class="width detail">
    <header><h1>${h(entry.title)}</h1>${entry.excerpt ? `<p class="deck">${h(entry.excerpt)}</p>` : ""}</header>${cover(entry, 'fetchpriority="high"')}
    ${images.length ? `<section class="project-gallery"><h2>Project photographs</h2><div class="gallery">${images.map(photoCaption).join("")}</div></section>` : ""}
    <div class="detail-grid"><div class="prose">${paragraphs(entry.body)}</div>${contact ? `<aside class="callout">
      <h2>Talk to our team</h2>${phoneLink(settings.service_phone)}<div class="actions">${settings.quote_url === pathname ? "" : cta(settings.quote_url, "Request a quote")}${cta(settings.booking_url, "Book a visit", "secondary")}</div></aside>` : ""}
    </div></article>` };
}

async function page(context) {
  const { pathname } = context;
  if (pathname === "/") return home(context);
  if (Object.hasOwn(collections, pathname)) return listing(context, collections[pathname]);
  const [, type, slug] = pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname === `/${type}/${slug}`
    ? detail(context, type, slug) : null;
}

const missing = () => ({ title: "Page not found", body: '<section class="width listing"><h1>Page not found</h1><p>That address is unavailable.</p><a href="/services">View our services</a></section>' });
const unavailable = () => ({ title: "Service information unavailable", body: '<section class="width listing"><h1>Service information unavailable</h1><p>Try again shortly to see current services.</p><a href="/">Return home</a></section>' });

export const theme = { manifest, layout, page, missing, unavailable };
