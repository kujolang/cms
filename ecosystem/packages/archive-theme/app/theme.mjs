import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const nav=[{label:"Collections",url:"/collections"},{label:"Projects",url:"/projects"},{label:"About",url:"/page/about-archive"}];
const titleLink=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;

function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Primary">${menu(menus.header,nav,pathname)}</nav></header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><a href="/">${h(settings.site_title)}</a>
    <nav aria-label="Footer">${menu(menus.footer,nav,pathname)}</nav></footer></body></html>`;
}

function cards(items,type) {
  if (!items.length) return '<p class="empty">There is nothing published in this collection.</p>';
  return `<ul class="${type === "photograph" ? "photos" : "cards"}">${items.map((entry)=>`<li><article>
    ${cover(entry,'loading="lazy"')}<h3>${titleLink(entry)}</h3><p>${h(entry.excerpt)}</p></article></li>`).join("")}</ul>`;
}

const associated = (items,field,slug)=>items.filter((entry)=>metadata(entry.meta_json)[field] === slug)
  .sort((left,right)=>Number(metadata(left.meta_json).display_order || 0)-Number(metadata(right.meta_json).display_order || 0));

async function home(context) {
  const {cms,settings}=context;
  const [collections,projects,hero]=await Promise.all([cms.list("photo_collection",{count:6}),cms.list("project",{count:4}),cms.entry("page","archive-home")]);
  const feature=hero || collections.items[0];
  return {body:`<section class="width hero"><header><h1>${h(hero?.title || settings.site_title)}</h1><p>${h(hero?.excerpt || settings.site_description)}</p></header>
    ${feature ? cover(feature,'fetchpriority="high"') : ""}</section>
    <section class="width band"><div class="section-head"><h2>Collections</h2><a href="/collections">All collections →</a></div>${cards(collections.items,"photo_collection")}</section>
    <section class="width band"><div class="section-head"><h2>Project notes</h2><a href="/projects">All projects →</a></div>${cards(projects.items,"project")}</section>`};
}

async function list(context,type,title) {
  const {cms,settings,searchParams,pathname}=context;
  const feed=await cms.recent(type);
  const items=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>
    ${cards(items.items,type)}${pager(items,pathname)}${feed.truncated ? '<p class="empty">This view contains up to 200 entries.</p>' : ""}</section>`};
}

async function detail(context,type,slug) {
  const {cms}=context;
  const entry=await cms.entry(type,slug);
  if (!entry) return null;
  const data=metadata(entry.meta_json);
  const collectionSlug=slugPattern.test(data.collection_slug || "") ? data.collection_slug : "";
  const isImage=type === "photograph";
  const [collection,images]=await Promise.all([
    isImage && collectionSlug ? cms.entry("photo_collection",collectionSlug) : null,
    isImage || type === "photo_collection" || type === "project" ? cms.recent("photograph") : {items:[]},
  ]);
  const related=type === "project" ? associated(images.items,"project_slug",slug) : associated(images.items,"collection_slug",type === "photo_collection" ? slug : collectionSlug);
  const current=related.findIndex((item)=>item.id===entry.id);
  const previous=current>0 ? related[current-1] : null;
  const next=current>=0 ? related[current+1] : null;
  const full=publicLink(data.full_image);
  return {...seo(entry,""),body:`<article class="width detail ${isImage ? "photo-detail":""}">
    <header>${collection ? `<p>${titleLink(collection)}</p>` : ""}<h1>${h(entry.title)}</h1>${entry.excerpt ? `<p class="deck">${h(entry.excerpt)}</p>` : ""}</header>
    ${cover(entry,'fetchpriority="high"')}${isImage ? `<div class="notes">${data.location ? `<p>${h(data.location)}</p>` : ""}
    ${data.capture_notes ? `<p>${h(data.capture_notes)}</p>` : ""}${full ? `<a href="${h(full)}">View full image</a>` : ""}</div>` : ""}
    <div class="prose">${paragraphs(entry.body)}</div>
    ${!isImage && related.length ? `<section class="band"><h2>Photographs</h2>${cards(related,"photograph")}</section>` : ""}
    ${isImage && (previous || next) ? `<nav aria-label="Photo navigation" class="pager">${previous ? titleLink(previous) : ""}${next ? titleLink(next) : ""}</nav>` : ""}
    </article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(pathname==="/collections") return list(context,"photo_collection","Collections");
  if(pathname==="/projects") return list(context,"project","Project notes");
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug) : null;
}
const missing=()=>({title:"Page not found",body:'<div class="width listing"><h1>Page not found</h1><p>This photograph or collection is unavailable.</p><a href="/collections">Browse collections</a></div>'});
const unavailable=()=>({title:"Archive temporarily unavailable",body:'<div class="width listing"><h1>Archive temporarily unavailable</h1><p>Try again shortly to load the photographs.</p><a href="/">Return home</a></div>'});
export const theme={manifest,layout,page,missing,unavailable};
