import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { cover, date, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, publicLink, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const sections = {
  "/programs": { type: "program", title: "Programs" },
  "/impact": { type: "impact_report", title: "Our impact" },
  "/campaigns": { type: "campaign", title: "Campaigns" },
  "/events": { type: "event", title: "Events" },
};
const primary = Object.entries(sections).map(([url, { title }]) => ({ label: title, url }));
const currencies = ["USD", "CAD", "EUR", "GBP"];
const limit = (value) => Number.isInteger(value) && value >= 0 && value <= 1_000_000_000_000;
const linked = (entry) => `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;

function button(url, label, style = "button") {
  const href = publicLink(url);
  return href ? `<a class="${style}" href="${h(href)}">${h(label)}</a>` : "";
}

function layout(context, page) {
  const { pathname, menus, settings } = context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Main navigation">${menu(menus.header, primary, pathname)}</nav>${button(settings.donation_url, "Donate", "donate")}</header>
    <main id="main" tabindex="-1">${page.body}</main>
    <footer class="foot"><div class="width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Footer">${menu(menus.footer, primary.slice(1), pathname)}</nav></div></footer></body></html>`;
}

function money(total, value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: currencies.includes(value) ? value : "USD", minimumFractionDigits: total % 100 ? 2 : 0,
  }).format(total / 100);
}

function progress(data, currency) {
  const goal = data.goal_cents;
  const received = data.raised_cents;
  if (!limit(goal) || goal === 0 || !limit(received)) return "";
  return `<div class="progress"><p><strong>${h(money(received, currency))}</strong> of ${h(money(goal, currency))} raised</p>
    <progress value="${Math.min(received, goal)}" max="${goal}" aria-label="Campaign progress"></progress></div>`;
}

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const startDate = (entry) => date(metadata(entry.meta_json).event_start);
const eventStamp = (entry) => {
  const time = startDate(entry);
  return time ? `<time class="event-date" datetime="${time.toISOString()}">${day.format(time)}</time>` : "";
};
const orderedEvents = (items) => [...items].sort((left, right) =>
  (startDate(left)?.getTime() ?? Infinity) - (startDate(right)?.getTime() ?? Infinity));

function cards(items, type) {
  if (!items.length) return '<p class="empty">No entries have been published here yet.</p>';
  return `<ul class="${type === "event" ? "events" : "cards"}">${items.map((entry) => `<li>${
    type === "event" ? eventStamp(entry) : cover(entry, 'loading="lazy"')
  }<div><h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p></div></li>`).join("")}</ul>`;
}

function campaign(entry, settings) {
  const data = metadata(entry.meta_json);
  const donation = publicLink(data.donation_url) || settings.donation_url;
  return `<article class="campaign-panel">${cover(entry, 'loading="lazy"')}<div class="campaign-copy">
    <h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p>${progress(data, settings.currency)}
    <div class="actions">${button(donation, "Donate")}${button(entryPath(entry), "Campaign details", "secondary")}</div></div></article>`;
}

async function home(context) {
  const { cms, settings } = context;
  const [programs, reports, campaigns, events, intro] = await Promise.all([
    cms.list("program", { count: 6 }), cms.list("impact_report", { count: 3 }), cms.list("campaign", { count: 8 }),
    cms.list("event", { count: 24 }), cms.entry("page", "cause-home"),
  ]);
  const chosen = campaigns.items.find((entry) => metadata(entry.meta_json).featured === true) || campaigns.items[0];
  const upcoming = orderedEvents(events.items).filter((entry) => !startDate(entry) || startDate(entry).getTime() >= Date.now() - 86_400_000).slice(0, 4);
  return { body: `<section class="intro"><div class="width hero"><div><h1>${h(intro?.title || settings.site_title)}</h1>
    <p>${h(intro?.excerpt || settings.site_description)}</p><div class="actions">${button(settings.volunteer_url, "Get involved")}
    ${button("/programs", "Explore programs", "secondary")}</div></div>${intro ? cover(intro, 'fetchpriority="high"') : ""}</div></section>
    <section class="width band"><div class="section-title"><h2>Our programs</h2><a href="/programs">View all →</a></div>${cards(programs.items, "program")}</section>
    ${chosen ? `<section class="campaign"><div class="width band"><div class="section-title"><h2>Current campaign</h2><a href="/campaigns">All campaigns →</a></div>${campaign(chosen, settings)}</div></section>` : ""}
    <div class="width dual"><section class="band"><h2>Upcoming events</h2>${cards(upcoming, "event")}</section>
    <section class="band"><h2>Impact reports</h2>${cards(reports.items, "impact_report")}</section></div>` };
}

async function listing(context, { title, type }) {
  const { cms, pathname, searchParams, settings } = context;
  const feed = await cms.recent(type);
  const found = paginate(type === "event" ? orderedEvents(feed.items) : feed.items, searchParams.get("page"), settings.page_size);
  const body = type === "campaign" && found.items.length ? found.items.map((entry) => campaign(entry, settings)).join("") : cards(found.items, type);
  return { title, body: `<section class="width listing"><h1>${h(title)}</h1><h2 class="sr-only">Published entries</h2>
    ${body}${pager(found, pathname)}${feed.truncated ? '<p class="empty">This view covers up to 200 entries.</p>' : ""}</section>` };
}

async function detail(context, type, slug) {
  const entry = await context.cms.entry(type, slug);
  if (!entry) return null;
  const data = metadata(entry.meta_json);
  const { settings } = context;
  const action = type === "campaign" ? button(publicLink(data.donation_url) || settings.donation_url, "Donate")
    : type === "event" ? button(data.registration_url, "Register")
    : type === "program" ? button(settings.volunteer_url, "Get involved") : "";
  return { ...seo(entry, ""), body: `<article class="width detail"><header>
    ${type === "event" ? eventStamp(entry) : ""}<h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p>
    ${type === "event" && data.venue ? `<p>${h(data.venue)}</p>` : ""}</header>${cover(entry, 'fetchpriority="high"')}
    ${type === "campaign" ? progress(data, settings.currency) : ""}<div class="prose">${paragraphs(entry.body)}</div>${action}</article>` };
}

async function page(context) {
  const { pathname } = context;
  if (pathname === "/") return home(context);
  if (Object.hasOwn(sections, pathname)) return listing(context, sections[pathname]);
  const [, type, slug] = pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname === `/${type}/${slug}`
    ? detail(context, type, slug) : null;
}

const missing = () => ({ title: "Page not found", body: '<div class="width listing"><h1>Page not found</h1><p>This page is unavailable.</p><a href="/programs">Explore current programs</a></div>' });
const unavailable = () => ({ title: "Site temporarily unavailable", body: '<div class="width listing"><h1>Site temporarily unavailable</h1><p>Try again shortly to see our work and events.</p><a href="/">Return home</a></div>' });
export const theme = { manifest, layout, page, missing, unavailable };
