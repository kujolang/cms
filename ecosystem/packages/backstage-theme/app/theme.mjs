import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { cover, date, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, publicLink, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const sections = {
  "/music": { type: "album", title: "Music" },
  "/artists": { type: "artist", title: "Artists" },
  "/tour": { type: "event", title: "Tour dates" },
  "/merch": { type: "product", title: "Merchandise" },
};
const standard = [...Object.entries(sections).map(([url, { title }]) => ({ label: title, url })), { label: "Press", url: "/page/press-kit" }];
const hrefFor = (entry) => `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
const printedDates = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function action(url, label, style = "action") {
  const href = publicLink(url);
  return href ? `<a href="${h(href)}" class="${style}">${h(label)}</a>` : "";
}
function layout(context, page) {
  const { settings, pathname, menus } = context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context, page)}</head><body>
    <a class="skip" href="#main">Skip to content</a>
    <header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Primary">${menu(menus.header, standard, pathname)}</nav></header>
    <main id="main" tabindex="-1">${page.body}</main>
    <footer class="foot width"><strong>${h(settings.site_title)}</strong>
      <nav aria-label="Footer">${menu(menus.footer, standard.slice(1, 4), pathname)}</nav>${action(settings.newsletter_url, "Subscribe", "text-link")}
    </footer></body></html>`;
}

function grid(items) {
  return items.length ? `<div class="grid">${items.map((entry) => `<article>${cover(entry,'loading="lazy"')}
    <h3>${hrefFor(entry)}</h3><p>${h(entry.excerpt)}</p></article>`).join("")}</div>`
    : '<p class="empty">Nothing has been announced here yet.</p>';
}

function showDateMarkup(start) {
  const showDate = (typeof start === "string" || typeof start === "number") && date(start);
  return showDate ? `<time datetime="${showDate.toISOString()}">${printedDates.format(showDate)}</time>` : "Dates pending";
}

function shows(items) {
  return items.length ? `<ol class="shows">${items.map((entry) => {
    const data = metadata(entry.meta_json);
    return `<li><span>${showDateMarkup(data.event_start)}</span>
    <div><h3>${hrefFor(entry)}</h3>${data.venue ? `<p>${h(data.venue)}</p>` : ""}</div>${action(data.tickets_url,"Tickets","text-link")}</li>`;
  }).join("")}</ol>` : '<p class="empty">No dates have been announced.</p>';
}

function tracklist(entries) {
  if (!entries.length) return '<p class="empty">The track list is unavailable.</p>';
  return `<ol class="tracklist">${entries.map((entry) => {
    const data = metadata(entry.meta_json);
    const audioUrl = publicLink(data.audio_url);
    return `<li><div><h3>${hrefFor(entry)}</h3><span>${h(data.duration_label)}</span></div>${audioUrl ? `<audio controls preload="metadata" aria-label="${h(entry.title)}" src="${h(audioUrl)}"><a href="${h(audioUrl)}">Play ${h(entry.title)}</a></audio>`: ""}</li>`;
  }).join("")}</ol>`;
}

const sortShows = (rows) => [...rows].sort((left, right) =>
  (date(metadata(left.meta_json).event_start)?.getTime() ?? Infinity) - (date(metadata(right.meta_json).event_start)?.getTime() ?? Infinity));

async function home(context) {
  const { cms, settings } = context;
  const [artists, albums, dates, products, feature] = await Promise.all([
    cms.list("artist", { count: 5 }), cms.list("album", { count: 6 }), cms.list("event", { count: 24 }),
    cms.list("product", { count: 4 }), cms.entry("page", "backstage-home"),
  ]);
  const newest = albums.items.find((entry) => metadata(entry.meta_json).featured === true) || albums.items[0];
  const hero = feature || newest;
  return { body: `<section class="hero width"><div class="hero-copy"><h1>${h(feature?.title || newest?.title || settings.site_title)}</h1>
    <p>${h(feature?.excerpt || newest?.excerpt || settings.site_description)}</p>${action(newest ? entryPath(newest) : "/music", "Hear the releases")}</div>
    ${hero ? cover(hero, 'fetchpriority="high"') : ""}</section>
    <section class="width band"><div class="section-head"><h2>Live shows</h2><a href="/tour">Full tour →</a></div>${shows(sortShows(dates.items).slice(0, 5))}</section>
    <section class="width band"><div class="section-head"><h2>Releases</h2><a href="/music">Discography →</a></div>${grid(albums.items)}</section>
    <div class="width duo"><section class="band"><h2>Artists</h2>${grid(artists.items)}</section>
    <section class="band"><h2>At the merch table</h2>${grid(products.items)}${action(settings.merch_url, "See merch","text-link")}</section></div>` };
}

async function listing(context, { title, type }) {
  const { cms, pathname, searchParams, settings } = context;
  const feed = await cms.recent(type);
  const result = paginate(type === "event" ? sortShows(feed.items) : feed.items, searchParams.get("page"), settings.page_size);
  return { title, body: `<section class="width listing"><h1>${h(title)}</h1><h2 class="sr-only">Published listings</h2>
    ${type === "event" ? shows(result.items) : grid(result.items)}${pager(result, pathname)}
    ${feed.truncated ? '<p class="empty">This view contains up to 200 entries.</p>' : ""}</section>` };
}

async function detail(context, type, slug) {
  const { cms } = context;
  const entry = await cms.entry(type, slug);
  if (!entry) return null;
  const data = metadata(entry.meta_json);
  const related = type === "album" ? (await cms.recent("track")).items.filter((track) => metadata(track.meta_json).album_slug === slug)
    .sort((left,right) => Number(metadata(left.meta_json).track_number || 0) - Number(metadata(right.meta_json).track_number || 0))
    : type === "artist" ? (await cms.recent("album")).items.filter((record) => metadata(record.meta_json).artist_slug === slug) : [];
  const artist = type === "album" && slugPattern.test(data.artist_slug || "") ? await cms.entry("artist", data.artist_slug) : null;
  const destination = type === "product" || type === "album" ? action(data.purchase_url,"Purchase")
    : type === "event" ? action(data.tickets_url,"Tickets") : type === "page" ? action(data.download_url, "Download press materials") : "";
  return { ...seo(entry,""), body: `<article class="width detail"><header><h1>${h(entry.title)}</h1>
    <p>${h(entry.excerpt)}</p>${artist ? `<p>By ${hrefFor(artist)}</p>` : ""}
    ${type === "event" ? `<p>${showDateMarkup(data.event_start)}${data.venue ? ` · ${h(data.venue)}` : ""}</p>` : ""}</header>
    ${cover(entry,'fetchpriority="high"')}<div class="prose">${paragraphs(entry.body)}</div>
    ${type === "album" ? `<section class="track-section"><h2>Tracks</h2>${tracklist(related)}</section>` : ""}
    ${type === "track" ? tracklist([entry]) : ""}
    ${type === "artist" ? `<section class="track-section"><h2>Discography</h2>${grid(related)}</section>`: ""}${destination}</article>` };
}

async function page(context) {
  if (context.pathname === "/") return home(context);
  if (Object.hasOwn(sections,context.pathname)) return listing(context,sections[context.pathname]);
  const [, type, slug] = context.pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && context.pathname === `/${type}/${slug}`
    ? detail(context,type,slug) : null;
}

const missing = () => ({ title:"Page not found", body:'<div class="width listing"><h1>Page not found</h1><p>Try the music or tour listing.</p><a href="/music">Browse releases</a></div>' });
const unavailable = () => ({ title:"Site temporarily unavailable", body:'<div class="width listing"><h1>Site temporarily unavailable</h1><p>Try again shortly for current releases and shows.</p><a href="/">Return home</a></div>' });
export const theme = { manifest, layout, page, missing, unavailable };
