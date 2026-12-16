import { documentLanguage } from "../kit.mjs";
import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,photoCaption,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const nav=[{label:"Projects",url:"/projects"},{label:"Collections",url:"/collections"},{label:"Studio",url:"/page/about-blueprint"}];
const linked=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
const defaultArt=`<figure class="drawing"><svg viewBox="0 0 760 510" role="img" aria-label="Architectural line drawing of a low building with a courtyard">
<rect width="760" height="510" fill="#e8edf2"/><path d="M37 385h686M53 412h650M108 433h541" fill="none" stroke="#8f9daf" stroke-width="2"/>
<path d="m75 359 95-109 104 0 64-66 261 4 85 81v90H75z" fill="#d7e0e9" stroke="#253b54" stroke-width="4"/>
<path d="m170 250 115 81 399-62M274 250l11 81v26m53-173 7 96 254-92m-254 92 93 62m46-117v112m43-122v116m42-109v103M99 359v-22h63v21m17 0v-65l67 42v23" fill="none" stroke="#253b54" stroke-width="4"/>
<path d="M82 360h601" stroke="#253b54" stroke-width="5"/></svg></figure>`;
function action(path,text,style="button") {
  const url=publicLink(path);
  return url?`<a class="${style}" href="${h(url)}">${h(text)}</a>`:"";
}
function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Primary">${menu(menus.header,nav,pathname)}</nav>
    ${action(settings.consultation_url,"Discuss a project","consult")}</header><main id="main" tabindex="-1">${page.body}</main>
    <footer class="foot width"><strong>${h(settings.site_title)}</strong><nav aria-label="Footer">${menu(menus.footer,nav,pathname)}</nav></footer></body></html>`;
}
function itemGrid(rows,type) {
  return rows.length?`<ol class="${type==="project"?"folio":"collections"}">${rows.map((entry)=>{
    const data=metadata(entry.meta_json);
    return `<li><article>${cover(entry,'loading="lazy"')}<div><h3>${linked(entry)}</h3>
      ${data.location?`<p class="project-note">${h(data.location)}</p>`:""}<p>${h(entry.excerpt)}</p></div></article></li>`;
  }).join("")}</ol>`:'<p class="empty">No entries have been published in this collection.</p>';
}
async function home(context) {
  const {cms,settings}=context;
  const [intro,projects,collections]=await Promise.all([cms.entry("page","blueprint-home"),cms.list("project",{count:8}),cms.list("project_collection",{count:6})]);
  const featured=projects.items.find((entry)=>metadata(entry.meta_json).featured===true) || projects.items[0];
  return {body:`<section class="width intro"><header><h1>${h(intro?.title||settings.site_title)}</h1><p>${h(intro?.excerpt||settings.site_description)}</p>
    ${action("/projects","Explore the portfolio","consult")}</header>${(intro&&cover(intro,'fetchpriority="high"'))||defaultArt}</section>
    ${featured?`<section class="width band"><div class="section-head"><h2>Featured project</h2><a href="/projects">All projects →</a></div>${itemGrid([featured],"project")}</section>`:""}
    <section class="width band"><div class="section-head"><h2>Collections</h2><a href="/collections">Browse collections →</a></div>
    ${itemGrid(collections.items,"project_collection")}</section>
    <aside class="inquiry"><div class="width"><h2>Discuss your project</h2>${action(settings.consultation_url,"Request a consultation")}</div></aside>`};
}
async function listing(context,type,title) {
  const {cms,settings,searchParams,pathname}=context;
  const feed=await cms.recent(type);
  const result=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>${itemGrid(result.items,type)}${pager(result,pathname)}
  ${feed.truncated?'<p class="empty">This view contains up to 200 entries.</p>':""}</section>`};
}
async function detail(context,type,slug) {
  const {cms,settings}=context;
  const entry=await cms.entry(type,slug);
  if(!entry)return null;
  const data=metadata(entry.meta_json);
  const children=type==="project_collection"?(await cms.recent("project")).items.filter((item)=>metadata(item.meta_json).collection_slug===slug):[];
  const details=[["Location",data.location],["Built area",data.area],["Completion",data.completed],["Client",data.client]].filter(([,value])=>typeof value==="string"&&value);
  const narrative=[["Brief",data.brief],["Design",data.design],["Materials",data.materials]].filter(([,value])=>typeof value==="string"&&value);
  const gallery=Array.isArray(data.gallery)?data.gallery.filter((image)=>image&&publicLink(image.src)&&typeof image.alt==="string").slice(0,18):[];
  const contact=typeof data.contact_email==="string"&&/^[A-Za-z0-9._+\-]{1,64}@[A-Za-z0-9.-]{1,140}\.[A-Za-z]{2,24}$/u.test(data.contact_email)?`<a href="mailto:${h(data.contact_email)}">${h(data.contact_email)}</a>`:"";
  return {...seo(entry,""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>
    ${cover(entry,'fetchpriority="high"')}${details.length?`<dl class="facts">${details.map(([label,value])=>`<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>`:""}
    <div class="prose">${paragraphs(entry.body)}${narrative.map(([label,value])=>`<section><h2>${label}</h2>${paragraphs(value)}</section>`).join("")}</div>
    ${gallery.length?`<section class="band"><h2>Project gallery</h2><div class="gallery">${gallery.map(photoCaption).join("")}</div></section>`:""}
    ${children.length?`<section class="band"><h2>Projects in this collection</h2>${itemGrid(children,"project")}</section>`:""}
    ${contact||(type!=="page"?action(settings.consultation_url,"Request a consultation"):"")}</article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/")return home(context);
  if(pathname==="/projects")return listing(context,"project","Projects");
  if(pathname==="/collections")return listing(context,"project_collection","Collections");
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type)&&slugPattern.test(slug||"")&&pathname===`/${type}/${slug}`?detail(context,type,slug):null;
}
const missing=()=>({title:"Project not found",body:'<section class="width listing"><h1>Page not found</h1><p>This project or page is unavailable.</p><a href="/projects">Browse projects</a></section>'});
const unavailable=()=>({title:"Portfolio unavailable",body:'<section class="width listing"><h1>Portfolio unavailable</h1><p>Try again shortly to view our projects.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
