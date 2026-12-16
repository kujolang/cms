import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
import { studioIllustration } from "./art.mjs";
const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,published,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const sections={"/shows":{type:"show",title:"Shows"},"/episodes":{type:"episode",title:"Episodes"},"/hosts":{type:"host",title:"Hosts"}};
const nav=Object.entries(sections).map(([url,{title}])=>({label:title,url}));
const linked=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}<link rel="alternate" type="application/rss+xml" title="Podcast feed" href="/podcast.xml"></head><body>
    <a class="skip" href="#main">Skip to content</a><header class="mast"><div class="width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Primary">${menu(menus.header,nav,pathname)}</nav><a class="feed-link" href="/podcast.xml">Podcast feed</a></div></header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><strong>${h(settings.site_title)}</strong>
    <nav aria-label="Footer">${menu(menus.footer,nav,pathname)}</nav></footer></body></html>`;
}
function nativeAudio(entry) {
  const url=publicLink(metadata(entry.meta_json).audio_url);
  return url ? `<audio controls preload="metadata" aria-label="${h(entry.title)}" src="${h(url)}"><a href="${h(url)}">Download audio</a></audio>`:"";
}
function cards(items,type) {
  return items.length ? `<ol class="${type==="episode"?"episodes":"grid"}">${items.map((entry)=>`<li><article>
    ${type!=="episode" ? cover(entry,'loading="lazy"'):""}<div><h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p>
    ${type==="episode" ? published(entry):""}</div>${type==="episode"?nativeAudio(entry):""}</article></li>`).join("")}</ol>`
    : '<p class="empty">Nothing has been published in this collection.</p>';
}
async function home(context) {
  const {settings,cms}=context;
  const [intro,episodes,shows,hosts]=await Promise.all([
    cms.entry("page","frequency-home"),cms.list("episode",{count:7}),cms.list("show",{count:6}),cms.list("host",{count:5}),
  ]);
  const latest=episodes.items[0];
  return {body:`<section class="hero"><div class="width hero-grid"><div><h1>${h(intro?.title||settings.site_title)}</h1>
    <p>${h(intro?.excerpt||settings.site_description)}</p><a class="button" href="/episodes">Browse episodes</a></div>
    ${(intro && cover(intro,'fetchpriority="high"')) || studioIllustration}</div></section>
    ${latest ? `<section class="width current"><div><p>Latest episode</p><h2>${linked(latest)}</h2><p>${h(latest.excerpt)}</p></div>${nativeAudio(latest)}</section>`:""}
    <section class="width band"><div class="section-head"><h2>Recent episodes</h2><a href="/episodes">All episodes →</a></div>${cards(episodes.items.slice(1),"episode")}</section>
    <div class="width sections"><section class="band"><h2>Shows</h2>${cards(shows.items,"show")}</section>
    <section class="band"><h2>Hosts</h2>${cards(hosts.items,"host")}</section></div>`};
}
async function index(context,{type,title}) {
  const {cms,pathname,settings,searchParams}=context;
  const feed=await cms.recent(type);
  const result=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>
    ${cards(result.items,type)}${pager(result,pathname)}${feed.truncated ? '<p class="empty">This page browses up to 200 entries.</p>' : ""}</section>`};
}
async function detail(context,type,slug) {
  const {cms}=context;
  const entry=await cms.entry(type,slug);
  if(!entry) return null;
  const data=metadata(entry.meta_json);
  const [show,related]=await Promise.all([
    type==="episode" && slugPattern.test(data.show_slug||"") ? cms.entry("show",data.show_slug):null,
    type==="show" ? cms.recent("episode"):type==="host" ? cms.recent("show"):{items:[]},
  ]);
  const children=related.items.filter((item)=>{
    const meta=metadata(item.meta_json);
    return type==="show" ? meta.show_slug===slug : (Array.isArray(meta.host_slugs)&&meta.host_slugs.includes(slug));
  });
  const transcript=typeof data.transcript==="string" ? data.transcript.slice(0,30000) : "";
  return {...seo(entry,""),body:`<article class="width detail"><header>${show?`<p>${linked(show)}</p>`:""}<h1>${h(entry.title)}</h1>
    <p class="deck">${h(entry.excerpt)}</p>${type==="episode" ? published(entry):""}</header>${cover(entry,'fetchpriority="high"')}
    ${type==="episode" ? nativeAudio(entry):""}<div class="prose">${paragraphs(entry.body)}</div>
    ${transcript && type==="episode"?`<section class="transcript"><h2>Transcript</h2>${paragraphs(transcript)}</section>`:""}
    ${children.length ? `<section class="band"><h2>${type==="show"?"Episodes":"Shows"}</h2>${cards(children,type==="show"?"episode":"show")}</section>`:""}</article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(Object.hasOwn(sections,pathname)) return index(context,sections[pathname]);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug):null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>This episode or page is unavailable.</p><a href="/episodes">Browse episodes</a></section>'});
const unavailable=()=>({title:"Audio site temporarily unavailable",body:'<section class="width listing"><h1>Audio site temporarily unavailable</h1><p>Try again shortly to load the recording catalog.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
