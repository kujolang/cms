import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const { cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, publicLink, seo, slugPattern } = kit;
const manifest = JSON.parse(readFileSync(new URL("../kujo-theme.json", import.meta.url)));
const routes = {
  "/shop": { type:"product", title:"Shop" },
  "/collections": { type:"collection", title:"Collections" },
  "/lookbooks": { type:"lookbook", title:"Lookbooks" },
};
const standard = Object.entries(routes).map(([url,{ title }]) => ({ label:title, url }));
const currencyCodes = ["USD", "CAD", "GBP", "EUR"];
const label = (entry) => `<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
const validPrice = (value) => Number.isInteger(value) && value >= 0 && value <= 100_000_000_000;
function money(value, code) {
  if (!validPrice(value)) return "";
  return new Intl.NumberFormat("en-US", { style:"currency", currency:currencyCodes.includes(code) ? code : "USD" }).format(value / 100);
}
function action(url, text, className = "action") {
  const href = publicLink(url);
  return href ? `<a class="${className}" href="${h(href)}">${h(text)}</a>` : "";
}
function layout(context,page) {
  const { settings, menus, pathname } = context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}<script type="module" src="/assets/cart.js"></script></head><body>
    <a class="skip" href="#main">Skip to content</a><header class="mast width">
    <a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Main navigation">${menu(menus.header,standard,pathname)}</nav>
    <nav aria-label="Shopping"><ul>${publicLink(settings.account_url) ? `<li>${action(settings.account_url,"Account","bare")}</li>` : ""}<li><a href="/cart">Bag</a></li></ul></nav></header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width">
    <a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Footer">${menu(menus.footer,standard,pathname)}</nav></footer></body></html>`;
}

function productGrid(items,currency) {
  return items.length ? `<div class="grid">${items.map((entry) => {
    const data = metadata(entry.meta_json);
    return `<article>${cover(entry,'loading="lazy"')}<h3>${label(entry)}</h3>
      ${entry.content_type_key === "product" && money(data.price_cents,currency) ? `<p class="price">${h(money(data.price_cents,currency))}</p>` : ""}
      <p>${h(entry.excerpt)}</p></article>`;
  }).join("")}</div>` : '<p class="empty">There are no published items here.</p>';
}

function variants(raw) {
  if (!Array.isArray(raw)) return [];
  const keys = new Set();
  return raw.filter((item) => {
    if (!item || !slugPattern.test(item.key || "") || keys.has(item.key) || typeof item.label !== "string" ||
        item.label.length > 96 || !item.label.trim() || typeof item.available !== "boolean") return false;
    keys.add(item.key);
    return true;
  }).slice(0,40);
}

function chooseVariant(entry,data,context) {
  const options = variants(data.variants);
  const declaredVariants = Object.hasOwn(data, "variants") && (!Array.isArray(data.variants) || data.variants.length > 0);
  if (declaredVariants && !options.length) return '<p class="unavailable">No purchase options are available.</p>';
  const key = context.searchParams.get("variant");
  const chosen = options.find((item) => item.key === key) || options.find((item) => item.available) || options[0];
  const selected = chosen || { key:"standard", label:"Standard", available:data.available !== false };
  const checkout = selected.available ? publicLink(selected.checkout_url) || (!options.length && publicLink(data.checkout_url)) : null;
  const price = validPrice(selected.price_cents) ? selected.price_cents : data.price_cents;
  const bag = selected.available && validPrice(price) ? `<button type="button" class="action"
     data-add-item="${h(JSON.stringify({ path:entryPath(entry), title:entry.title, variant:selected.key, label:selected.label,
      priceCents:price, currency:currencyCodes.includes(context.settings.currency) ? context.settings.currency : "USD" }))}">Add to bag</button>` : "";
  const availability = selected.available ? "" : '<p class="unavailable">This option is unavailable.</p>';
  return `${options.length ? `<form action="${entryPath(entry)}" method="get"><label>Size or colour
    <select name="variant">${options.map((item) => `<option value="${h(item.key)}"${item.key === selected.key ? " selected" : ""}>
    ${h(item.label)}${item.available ? "" : " (unavailable)"}</option>`).join("")}</select></label><button>Choose</button></form>` : ""}
    <p class="price">${h(money(price,context.settings.currency))}</p>${availability}<div class="actions">${bag}${action(checkout,"Buy selected option","bare")}</div>
    <p class="cart-status" data-cart-status aria-live="polite"></p>`;
}

function sizeGuide(raw) {
  if (!Array.isArray(raw)) return "";
  const rows = raw.filter((row) => row && typeof row.size === "string" && typeof row.chest === "string" && typeof row.length === "string").slice(0,20);
  return rows.length ? `<details class="size-guide"><summary>Size guide</summary><table><caption>Garment measurements</caption><thead>
    <tr><th scope="col">Size</th><th scope="col">Chest</th><th scope="col">Length</th></tr></thead><tbody>${rows.map((row) =>
      `<tr><th scope="row">${h(row.size)}</th><td>${h(row.chest)}</td><td>${h(row.length)}</td></tr>`).join("")}</tbody></table></details>` : "";
}

async function home(context) {
  const { cms,settings } = context;
  const [products,collections,looks,entry] = await Promise.all([
    cms.list("product",{count:8}),cms.list("collection",{count:4}),cms.list("lookbook",{count:4}),cms.entry("page","thread-home"),
  ]);
  const hero = entry || products.items[0];
  return { body:`<section class="width hero">${hero ? cover(hero,'fetchpriority="high"') : ""}
    <div><h1>${h(entry?.title || settings.site_title)}</h1><p>${h(entry?.excerpt || settings.site_description)}</p>${action("/shop","Shop the collection")}</div></section>
    <section class="width band"><div class="section-head"><h2>Latest pieces</h2><a href="/shop">Shop all →</a></div>${productGrid(products.items,settings.currency)}</section>
    <section class="width band"><div class="section-head"><h2>Collections</h2><a href="/collections">Explore collections →</a></div>${productGrid(collections.items,settings.currency)}</section>
    <section class="width band"><div class="section-head"><h2>Lookbooks</h2><a href="/lookbooks">All lookbooks →</a></div>${productGrid(looks.items,settings.currency)}</section>` };
}

async function list(context,{title,type}) {
  const { cms,searchParams,pathname,settings } = context;
  const feed = await cms.recent(type);
  const page = paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published items</h2>
    ${productGrid(page.items,settings.currency)}${pager(page,pathname)}${feed.truncated ? '<p class="empty">This view contains up to 200 published entries.</p>' : ""}</section>`};
}

async function detail(context,type,slug) {
  const {cms,settings} = context;
  const entry = await cms.entry(type,slug);
  if (!entry) return null;
  const data = metadata(entry.meta_json);
  if (type === "product") return {...seo(entry,""),body:`<article class="width detail product-detail">
    ${cover(entry,'fetchpriority="high"')}
    <div><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p>${chooseVariant(entry,data,context)}${sizeGuide(data.size_guide)}
    <div class="prose">${paragraphs(entry.body)}</div></div></article>`};
  const related = type === "collection" || type === "lookbook" ? (await cms.recent("product")).items.filter((product) => {
    const productMeta = metadata(product.meta_json);
    return productMeta.collection_slug === (data.collection_slug || slug) || (Array.isArray(data.product_slugs) && data.product_slugs.includes(product.slug));
  }) : [];
  return {...seo(entry,""),body:`<article class="width detail showcase"><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p>
    ${cover(entry,'fetchpriority="high"')}<div class="prose">${paragraphs(entry.body)}</div>
    ${related.length ? `<section class="band"><h2>Pieces in this collection</h2>${productGrid(related,settings.currency)}</section>` : ""}</article>`};
}

function cart(context) {
  return { title:"Your bag", robots:"noindex,follow",body:`<section class="width listing bag"><h1>Your bag</h1>
    <p data-cart-empty>Your bag is empty.</p><ul data-cart-list></ul><p data-cart-summary aria-live="polite"></p>
    <div class="actions">${action(context.settings.shop_url,"Open the connected store")}${action("/shop","Continue shopping","bare")}</div>
    <noscript><p>Enable JavaScript to use the browser bag. You can still buy a published option directly if checkout is configured.</p></noscript></section>`};
}
async function page(context) {
  const {pathname} = context;
  if (pathname === "/") return home(context);
  if (pathname === "/cart") return cart(context);
  if (Object.hasOwn(routes,pathname)) return list(context,routes[pathname]);
  const [,type,slug] = pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname === `/${type}/${slug}` ? detail(context,type,slug) : null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>That piece or page is unavailable.</p><a href="/shop">Continue shopping</a></section>'});
const unavailable=()=>({title:"Store temporarily unavailable",body:'<section class="width listing"><h1>Store temporarily unavailable</h1><p>Try again shortly to load the collection.</p><a href="/">Return home</a></section>'});
export const theme = {manifest,layout,page,missing,unavailable};
