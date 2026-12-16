import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
import { deskIllustration } from "./art.mjs";
const {cover,date,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const nav=[{label:"Books",url:"/books"},{label:"Biography",url:"/page/biography"},{label:"Speaking",url:"/speaking"}];
const label=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
function link(value,label,style="button") {
  const href=publicLink(value);
  return href ? `<a class="${style}" href="${h(href)}">${h(label)}</a>`:"";
}
function layout(context,page) {
  const {settings,pathname,menus}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body>
    <a class="skip" href="#main">Skip to content</a><header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Primary">${menu(menus.header,nav,pathname)}</nav>${link(settings.newsletter_url,"Newsletter","bare")}</header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><strong>${h(settings.site_title)}</strong>
    <nav aria-label="Footer">${menu(menus.footer,nav,pathname)}</nav></footer></body></html>`;
}
const printDate=new Intl.DateTimeFormat("en-US",{year:"numeric",month:"short",day:"numeric",timeZone:"UTC"});
function shows(entries) {
  return entries.length ? `<ul class="events">${entries.map((entry)=>{
    const notice=metadata(entry.meta_json);
    const time=date(notice.event_start);
    return `<li>${time ? `<time datetime="${time.toISOString()}">${printDate.format(time)}</time>`:""}
      <div><h3>${label(entry)}</h3><p>${h(notice.venue || entry.excerpt)}</p></div>${link(notice.tickets_url,"Event details","bare")}</li>`;
  }).join("")}</ul>`:'<p class="empty">No appearances have been announced.</p>';
}
function books(entries) {
  return entries.length ? `<div class="books">${entries.map((entry)=>`<article>${cover(entry,'loading="lazy"')}<div>
    <h3>${label(entry)}</h3><p>${h(entry.excerpt)}</p></div></article>`).join("")}</div>`:'<p class="empty">Books will appear here when published.</p>';
}
function reviews(entries) {
  return entries.length ? `<ul class="reviews">${entries.map((entry)=>`<li><blockquote>${paragraphs(entry.excerpt || entry.title)}</blockquote>
    <p>${h(metadata(entry.meta_json).reviewer_name)}</p></li>`).join("")}</ul>`:"";
}
async function home(context) {
  const {settings,cms}=context;
  const [available,events,bio,quotes]=await Promise.all([cms.list("book",{count:7}),cms.list("event",{count:8}),
    cms.entry("page","biography"),cms.list("review",{count:5})]);
  return {body:`<section class="width intro"><div><h1>${h(settings.site_title)}</h1><p>${h(settings.site_description)}</p>
    <div class="actions">${link("/books","Read about the books")}${bio ? link(entryPath(bio),"Author biography","bare"):""}</div></div>
    ${(bio && cover(bio,'fetchpriority="high"')) || deskIllustration}</section>
    <section class="width band"><div class="heading"><h2>Books</h2><a href="/books">Browse all →</a></div>${books(available.items)}</section>
    ${quotes.items.length ? `<section class="praise"><div class="width band"><h2>Reviews</h2>${reviews(quotes.items)}</div></section>`:""}
    <section class="width band"><div class="heading"><h2>Appearances</h2><a href="/speaking">Speaking schedule →</a></div>${shows(events.items)}</section>`};
}
async function archive(context,type,title) {
  const {cms,searchParams,settings,pathname}=context;
  const feed=await cms.recent(type);
  const result=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>
    ${type==="book" ? books(result.items):shows(result.items)}${pager(result,pathname)}
    ${feed.truncated ? '<p class="empty">This view contains up to 200 entries.</p>':""}</section>`};
}
async function detail(context,type,slug) {
  const {cms}=context;
  const entry=await cms.entry(type,slug);
  if(!entry) return null;
  const data=metadata(entry.meta_json);
  const related=type==="book" ? (await cms.recent("review")).items.filter((item)=>metadata(item.meta_json).book_slug===slug).slice(0,8):[];
  const excerpt=typeof data.book_excerpt==="string" ? data.book_excerpt.slice(0,20_000):"";
  return {...seo(entry,""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>
    ${cover(entry,'fetchpriority="high"')}<div class="prose">${paragraphs(entry.body)}</div>
    ${type==="book" && excerpt ? `<section class="excerpt"><h2>Excerpt</h2>${paragraphs(excerpt)}</section>`:""}
    ${related.length ? `<section class="band"><h2>Reviews</h2>${reviews(related)}</section>`:""}
    ${type==="book" ? link(data.purchase_url,"Find a copy") : type==="event" ? shows([entry]):""}</article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(pathname==="/books") return archive(context,"book","Books");
  if(pathname==="/speaking") return archive(context,"event","Speaking and appearances");
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug):null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>This book or page is unavailable.</p><a href="/books">Browse books</a></section>'});
const unavailable=()=>({title:"Site temporarily unavailable",body:'<section class="width listing"><h1>Site temporarily unavailable</h1><p>Try again shortly to load the author site.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
