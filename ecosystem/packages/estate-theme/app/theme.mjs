import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, photoCaption, publicLink, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const nav = [{ label: "Find a property", url: "/properties" }, { label: "Our agents", url: "/agents" }, { label: "Inquiries", url: "/page/headland-inquiries" }];
const currencies = new Set(["USD", "CAD", "GBP", "EUR"]);
const safeNumber = (value, minimum, maximum) => Number.isInteger(value) && value >= minimum && value <= maximum;
const link = (entry) => `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
const shortText = (value) => typeof value === "string" && value.length <= 120 ? value : "";

function layout(context, page) {
  const { pathname, menus, settings } = context;
  const viewings = publicLink(settings.inquiry_url);
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body>
    <a class="skip" href="#main">Skip to content</a><header class="mast width">
    <a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Main navigation">${menu(menus.header, nav, pathname)}</nav>${viewings ? `<a class="nav-inquiry" href="${h(viewings)}">${h(settings.inquiry_label)}</a>` : ""}</header>
    <main id="main" tabindex="-1">${page.body}</main>
    <footer class="foot"><div class="width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Footer">${menu(menus.footer, nav.slice(0, 2), pathname)}</nav></div></footer>
  </body></html>`;
}

function price(value, currency) {
  if (!safeNumber(value, 0, 1_000_000_000_000)) return "";
  const displayCurrency = currencies.has(currency) ? currency : "USD";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: displayCurrency, minimumFractionDigits: value % 100 ? 2 : 0 }).format(value / 100);
}

function facts(data) {
  const features = [
    [data.beds, "Bedrooms", 0, 100], [data.baths, "Bathrooms", 0, 100], [data.sqft, "Sq ft", 1, 100_000],
  ].filter(([value, , minimum, maximum]) => safeNumber(value, minimum, maximum));
  if (!features.length) return "";
  return `<dl class="facts">${features.map(([value, label]) => `<div><dt>${h(label)}</dt><dd>${value.toLocaleString("en-US")}</dd></div>`).join("")}</dl>`;
}

function card(entry, currency) {
  const data = metadata(entry.meta_json);
  const amount = price(data.price_cents, currency);
  return `<article class="property">${cover(entry, 'loading="lazy"')}
    <div class="property-copy"><span class="location">${h(shortText(data.location))}</span>
    <h3>${link(entry)}</h3>${amount ? `<p class="price">${h(amount)}</p>` : ""}${facts(data)}
    ${entry.excerpt ? `<p class="summary">${h(entry.excerpt)}</p>` : ""}</div></article>`;
}

function propertyCards(items, currency) {
  return items.length ? `<div class="properties">${items.map((entry) => card(entry, currency)).join("")}</div>`
    : '<p class="empty">No properties match the current filters.</p>';
}

function facets(entries, key) {
  return [...new Set(entries.map((entry) => shortText(metadata(entry.meta_json)[key])).filter(Boolean))].sort();
}

function filters(context, entries, selected, compact = false) {
  const options = (values, value, label) => `<option value="">${label}</option>${values.map((item) =>
    `<option value="${h(item)}"${item === value ? " selected" : ""}>${h(item)}</option>`).join("")}`;
  return `<form class="filter-bar${compact ? " compact" : ""}" action="/properties" aria-label="Filter properties">
    <label>Location<select name="location">${options(facets(entries, "location"), selected.location, "Any location")}</select></label>
    <label>Property type<select name="type">${options(facets(entries, "property_type"), selected.type, "All property types")}</select></label>
    <label>Minimum beds<select name="beds">${options(["1", "2", "3", "4", "5"], selected.beds, "Any")}</select></label>
    <label>Maximum price (${h(currencies.has(context.settings.currency) ? context.settings.currency : "USD")})
      <input name="max_price" type="number" min="0" max="10000000000" step="1" value="${h(selected.max_price)}" placeholder="Any price"></label>
    <button type="submit">Find properties</button></form>`;
}

function agentsMarkup(entries) {
  if (!entries.length) return '<p class="empty">Agent profiles will appear once published.</p>';
  return `<ul class="agents">${entries.map((agent) => `<li>${cover(agent, 'loading="lazy"')}
      <div><h3>${link(agent)}</h3><p>${h(agent.excerpt)}</p></div></li>`).join("")}</ul>`;
}

async function home(context) {
  const { cms, settings } = context;
  const [properties, agents, intro] = await Promise.all([
    cms.list("property", { count: 24 }), cms.list("agent", { count: 6 }), cms.entry("page", "estate-home"),
  ]);
  const selected = properties.items.filter((entry) => metadata(entry.meta_json).featured === true);
  const items = (selected.length ? selected : properties.items).slice(0, 6);
  const visual = intro && cover(intro, 'fetchpriority="high"');
  return { body: `<section class="hero"><div class="width hero-grid"><div>
    <h1>${h(intro?.title || settings.site_title)}</h1><p>${h(intro?.excerpt || settings.site_description)}</p></div>
    ${visual || ""}</div></section>
    <div class="width search-panel">${filters(context, properties.items, {}, true)}</div>
    <section class="width segment"><div class="section-head"><h2>Featured properties</h2><a href="/properties">View all listings →</a></div>${propertyCards(items, settings.currency)}</section>
    <section class="width segment"><div class="section-head"><h2>Meet the agents</h2><a href="/agents">View all agents →</a></div>${agentsMarkup(agents.items)}</section>` };
}

async function properties(context) {
  const { cms, searchParams, settings, pathname, siteOrigin } = context;
  const feed = await cms.recent("property");
  const location = shortText(searchParams.get("location")) || "";
  const type = shortText(searchParams.get("type")) || "";
  const beds = /^[1-5]$/.test(searchParams.get("beds") || "") ? searchParams.get("beds") : "";
  const max = searchParams.get("max_price") || "";
  const maxPrice = /^\d{1,11}$/.test(max) && Number(max) <= 10_000_000_000 ? max : "";
  const entries = feed.items.filter((entry) => {
    const data = metadata(entry.meta_json);
    return (!location || data.location === location) && (!type || data.property_type === type) &&
      (!beds || safeNumber(data.beds, Number(beds), 100)) &&
      (!maxPrice || safeNumber(data.price_cents, 0, Number(maxPrice) * 100));
  });
  const selected = { location, type, beds, max_price: maxPrice };
  const slice = paginate(entries, searchParams.get("page"), settings.page_size);
  const query = new URLSearchParams(Object.entries(selected).filter(([, value]) => value));
  const hasFilters = query.size > 0;
  function pageUrl(page) {
    const params = new URLSearchParams(query);
    if (page > 1) params.set("page", String(page));
    return `${pathname}${params.size ? `?${params}` : ""}`;
  }
  return { title: "Properties", canonical: new URL(hasFilters ? pathname : pageUrl(slice.page), siteOrigin).href,
    robots: hasFilters ? "noindex,follow" : "", body: `<section class="width listing">
    <h1>Find a property</h1>${filters(context, feed.items, selected)}
    <div class="section-head"><h2>${entries.length} ${entries.length === 1 ? "property" : "properties"}</h2>${
      hasFilters ? '<a href="/properties">Reset filters</a>' : ""
    }</div>${propertyCards(slice.items, settings.currency)}
    ${slice.page > 1 || slice.more ? `<nav aria-label="Property pages" class="pager">${slice.page > 1 ? `<a href="${h(pageUrl(slice.page - 1))}">← Previous</a>` : ""}
      ${slice.more ? `<a href="${h(pageUrl(slice.page + 1))}">Next →</a>` : ""}</nav>` : ""}
    ${feed.truncated ? '<p class="empty">Filters cover the newest 200 properties.</p>' : ""}</section>` };
}

function emailLink(value) {
  return typeof value === "string" && /^[A-Za-z0-9.!_+\-]{1,64}@[A-Za-z0-9.-]{1,140}\.[A-Za-z]{2,24}$/u.test(value)
    ? `<a href="mailto:${h(value)}">${h(value)}</a>` : "";
}

async function single(context, type, slug) {
  const { cms, settings } = context;
  const entry = await cms.entry(type, slug);
  if (!entry) return null;
  const data = metadata(entry.meta_json);
  const agent = type === "property" && slugPattern.test(data.agent_slug || "") ? await cms.entry("agent", data.agent_slug) : null;
  const amount = type === "property" && price(data.price_cents, settings.currency);
  const seller = agent && `<aside class="agent-panel"><h2>Listing agent</h2><p>${link(agent)}</p><p>${emailLink(metadata(agent.meta_json).contact_email)}</p></aside>`;
  const gallery = Array.isArray(data.gallery) ? data.gallery.filter((image) =>
    image && publicLink(image.src) && typeof image.alt === "string").slice(0, 20) : [];
  const contact = type === "property" ? publicLink(data.inquiry_url) || publicLink(settings.inquiry_url) : null;
  const address = [shortText(data.street_address), shortText(data.location)].filter(Boolean).join(", ");
  return { ...seo(entry, ""), body: `<article class="width detail">
    <header><h1>${h(entry.title)}</h1>${address ? `<p class="location">${h(address)}</p>` : ""}
    ${amount ? `<p class="price">${h(amount)}</p>` : ""}${type === "property" ? facts(data) : ""}</header>${cover(entry, 'fetchpriority="high"')}
    ${gallery.length ? `<section class="gallery-section"><h2>Property gallery</h2><div class="gallery">${gallery.map(photoCaption).join("")}</div></section>` : ""}
    <div class="property-detail-grid"><div><div class="prose">${entry.excerpt ? `<p class="deck">${h(entry.excerpt)}</p>` : ""}${paragraphs(entry.body)}</div>
    ${contact ? `<a class="button" href="${h(contact)}">${h(settings.inquiry_label)}</a>` : emailLink(data.contact_email)}</div>${seller || ""}</div>
  </article>` };
}

async function agentDirectory(context) {
  const { cms, pathname, searchParams, settings } = context;
  const { items } = await cms.recent("agent");
  const result = paginate(items, searchParams.get("page"), settings.page_size);
  return { title: "Agents", body: `<section class="width listing"><h1>Our agents</h1><h2 class="sr-only">Agent directory</h2>
    ${agentsMarkup(result.items)}${pager(result, pathname)}</section>` };
}

async function page(context) {
  const { pathname } = context;
  if (pathname === "/") return home(context);
  if (pathname === "/properties") return properties(context);
  if (pathname === "/agents") return agentDirectory(context);
  const [, type, slug] = pathname.split("/");
  if (!manifest.content_types.includes(type) || !slugPattern.test(slug || "") || pathname !== `/${type}/${slug}`) return null;
  return single(context, type, slug);
}

const missing = () => ({ title: "Listing not found", body: '<div class="width listing"><h1>Page not found</h1><p>This listing or page is unavailable.</p><a class="button" href="/properties">View available properties</a></div>' });
const unavailable = () => ({ title: "Listings temporarily unavailable", body: '<div class="width listing"><h1>Listings temporarily unavailable</h1><p>Try again shortly to check published listings.</p><a class="button" href="/">Return to the homepage</a></div>' });

export const theme = { manifest, layout, page, missing, unavailable };
