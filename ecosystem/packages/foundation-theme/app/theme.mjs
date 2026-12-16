import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const directories={
  "/services":{type:"service",title:"Services"},"/team":{type:"team_member",title:"Our team"},
  "/locations":{type:"location",title:"Locations"},"/faq":{type:"faq",title:"Frequently asked questions"},
  "/reviews":{type:"review",title:"Customer testimonials"},
};
const standard=Object.entries(directories).slice(0,3).map(([url,{title}])=>({label:title,url}));
const linked=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
function action(value,label,style="button") {
  const url=publicLink(value);
  return url ? `<a href="${h(url)}" class="${style}">${h(label)}</a>` : "";
}
function email(value) {
  return typeof value==="string" && /^[A-Za-z0-9.!_+\-]{1,64}@[A-Za-z0-9.-]{1,140}\.[A-Za-z]{2,24}$/u.test(value)
    ? `<a href="mailto:${h(value)}">${h(value)}</a>` : "";
}
function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body>
    <a class="skip" href="#main">Skip to content</a><header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Primary">${menu(menus.header,standard,pathname)}</nav>${action(settings.contact_url,"Contact","contact")}</header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot"><div class="width"><a class="brand" href="/">${h(settings.site_title)}</a>
      <nav aria-label="Footer">${menu(menus.footer,[...standard,{label:"FAQ",url:"/faq"}],pathname)}</nav></div></footer></body></html>`;
}
function cards(items,type) {
  if(!items.length) return '<p class="empty">Information will appear here when published.</p>';
  if(type==="faq") return `<div class="faq">${items.map((entry)=>`<details><summary>${h(entry.title)}</summary>${paragraphs(entry.body || entry.excerpt)}</details>`).join("")}</div>`;
  if(type==="review") return `<ul class="reviews">${items.map((entry)=>`<li><blockquote>${paragraphs(entry.excerpt || entry.title)}</blockquote>
    <p>${h(metadata(entry.meta_json).reviewer_name)}</p></li>`).join("")}</ul>`;
  return `<div class="${type==="location" ? "locations":"cards"}">${items.map((entry)=>`<article>${cover(entry,'loading="lazy"')}
    <h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p>${type==="location" ? `<p class="address">${h(metadata(entry.meta_json).address)}</p>` : ""}</article>`).join("")}</div>`;
}
function section(key,items,type,title) {
  return `<section class="width band"><div class="section-head"><h2>${h(title)}</h2><a href="${key}">View all →</a></div>${cards(items,type)}</section>`;
}
async function home(context) {
  const {cms,settings}=context;
  const [intro,services,team,reviews,locations,questions]=await Promise.all([cms.entry("page","foundation-home"),
    cms.list("service",{count:6}),cms.list("team_member",{count:5}),cms.list("review",{count:4}),
    cms.list("location",{count:4}),cms.list("faq",{count:4,fields:"id,title,slug,status,content_type_key,excerpt,body"}),
  ]);
  return {body:`<section class="hero"><div class="width hero-inner">${intro ? cover(intro,'fetchpriority="high"') : ""}
    <div><h1>${h(intro?.title || settings.site_title)}</h1><p>${h(intro?.excerpt || settings.site_description)}</p>
    <div class="actions">${action(settings.contact_url,"Talk to our team")}${action("/services","Explore services","bare")}</div></div></div></section>
    ${section("/services",services.items,"service","What we do")}${section("/team",team.items,"team_member","Our team")}
    ${section("/reviews",reviews.items,"review","From recent customers")}
    <div class="locations-band">${section("/locations",locations.items,"location","Visit our workshop")}</div>
    ${section("/faq",questions.items,"faq","Answers to common questions")}`};
}
async function list(context,{type,title}) {
  const {cms,settings,pathname,searchParams}=context;
  const result=await cms.recent(type,type==="faq" ? {fields:"id,title,slug,status,content_type_key,excerpt,body"} : {});
  const page=paginate(result.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>
    ${cards(page.items,type)}${pager(page,pathname)}${result.truncated ? '<p class="empty">This view contains up to 200 entries.</p>' : ""}</section>`};
}
async function detail(context,type,slug) {
  const {cms,settings}=context;
  const entry=await cms.entry(type,slug);
  if(!entry) return null;
  const data=metadata(entry.meta_json);
  return {...seo(entry,""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>
    ${cover(entry,'fetchpriority="high"')}<div class="prose">${paragraphs(entry.body)}</div>
    ${type==="location" ? `<div class="location-detail"><h2>Visit</h2>${paragraphs(data.address)}${paragraphs(data.hours)}${action(data.directions_url,"Directions","bare")}</div>` : ""}
    ${data.contact_email ? email(data.contact_email) : type!=="page" ? action(settings.contact_url,"Contact us") : ""}</article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(Object.hasOwn(directories,pathname)) return list(context,directories[pathname]);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug):null;
}
const missing=()=>({title:"Page not found",body:'<div class="width listing"><h1>Page not found</h1><p>This page is unavailable.</p><a href="/services">Explore our services</a></div>'});
const unavailable=()=>({title:"Website temporarily unavailable",body:'<div class="width listing"><h1>Website temporarily unavailable</h1><p>Try again shortly to load current information.</p><a href="/">Return home</a></div>'});
export const theme={manifest,layout,page,missing,unavailable};
