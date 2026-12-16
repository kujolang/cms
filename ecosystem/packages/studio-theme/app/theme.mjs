import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,photoCaption,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const sections={"/work":{type:"project",title:"Project archive"},"/services":{type:"service",title:"Services"},"/experience":{type:"experience",title:"Experience"},"/testimonials":{type:"review",title:"Testimonials"}};
const nav=[{label:"Work",url:"/work"},{label:"Services",url:"/services"},{label:"Experience",url:"/experience"}];
const linked=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
function link(value,label,style="action") {
  const url=publicLink(value);
  return url ? `<a class="${style}" href="${h(url)}">${h(label)}</a>` : "";
}
function layout(context,page) {
  const {settings,pathname,menus}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Primary">${menu(menus.header,nav,pathname)}</nav></header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><strong>${h(settings.site_title)}</strong>
      <nav aria-label="Footer">${menu(menus.footer,nav,pathname)}</nav>${link(settings.contact_url,"Contact","bare")}</footer></body></html>`;
}

function projects(items) {
  return items.length ? `<ol class="projects">${items.map((entry)=>`<li><article>
    ${cover(entry,'loading="lazy"')}<div><h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p></div></article></li>`).join("")}</ol>`
    : '<p class="empty">No published projects are available yet.</p>';
}
function stacked(items,type) {
  return items.length ? `<ul class="stack">${items.map((entry)=>{
    const data=metadata(entry.meta_json);
    if(type==="review") return `<li><blockquote>${paragraphs(entry.excerpt || entry.title)}</blockquote><p>${h(data.reviewer_name)}</p></li>`;
    return `<li>${type==="experience" && data.period ? `<span>${h(data.period)}</span>`:""}<h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p></li>`;
  }).join("")}</ul>` : '<p class="empty">Information has not been published here yet.</p>';
}

async function home(context) {
  const {cms,settings}=context;
  const [intro,work,services,history,quotes]=await Promise.all([cms.entry("page","studio-home"),cms.list("project",{count:6}),
    cms.list("service",{count:6}),cms.list("experience",{count:6}),cms.list("review",{count:4})]);
  return {body:`<section class="width intro"><div><h1>${h(intro?.title || settings.site_title)}</h1><p>${h(intro?.excerpt || settings.site_description)}</p>
    ${link(settings.contact_url,"Get in touch")}</div>${intro ? cover(intro,'fetchpriority="high"') : ""}</section>
    <section class="width band"><div class="section-head"><h2>Selected work</h2><a href="/work">All projects →</a></div>${projects(work.items)}</section>
    <div class="width profile-grid"><section class="band"><h2>Services</h2>${stacked(services.items,"service")}</section>
    <section class="band"><h2>Experience</h2>${stacked(history.items,"experience")}</section></div>
    <section class="width band"><h2>Testimonials</h2>${stacked(quotes.items,"review")}</section>`};
}

async function listing(context,{type,title}) {
  const feed=await context.cms.recent(type);
  const selection=paginate(feed.items,context.searchParams.get("page"),context.settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>
    ${type==="project" ? projects(selection.items):stacked(selection.items,type)}${pager(selection,context.pathname)}
    ${feed.truncated ? '<p class="empty">This view includes up to 200 recent entries.</p>' : ""}</section>`};
}

async function detail(context,type,slug) {
  const entry=await context.cms.entry(type,slug);
  if(!entry) return null;
  const data=metadata(entry.meta_json);
  const gallery=Array.isArray(data.gallery) ? data.gallery.filter((image)=>image && publicLink(image.src) && typeof image.alt==="string").slice(0,18):[];
  const mail=typeof data.contact_email==="string" && /^[A-Za-z0-9._+\-]{1,64}@[A-Za-z0-9.-]{1,140}\.[A-Za-z]{2,24}$/u.test(data.contact_email)
    ? `<a href="mailto:${h(data.contact_email)}">${h(data.contact_email)}</a>`:"";
  return {...seo(entry,""),body:`<article class="width detail">
    <header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p>
    ${data.period ? `<p>${h(data.period)}</p>`:""}</header>${cover(entry,'fetchpriority="high"')}
    <div class="prose">${paragraphs(entry.body)}</div>
    ${gallery.length ? `<section class="band"><h2>Project images</h2><div class="gallery">${gallery.map(photoCaption).join("")}</div></section>`:""}
    ${mail || (type!=="page" ? link(context.settings.contact_url,"Get in touch"):"")}</article>`};
}

async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(Object.hasOwn(sections,pathname)) return listing(context,sections[pathname]);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug):null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>This project or page is unavailable.</p><a href="/work">Browse projects</a></section>'});
const unavailable=()=>({title:"Portfolio temporarily unavailable",body:'<section class="width listing"><h1>Portfolio temporarily unavailable</h1><p>Try again shortly to load published work.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
