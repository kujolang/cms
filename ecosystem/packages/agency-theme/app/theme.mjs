import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,photoCaption,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const sections={"/work":{title:"Case studies",type:"case_study"},"/services":{title:"Services",type:"service"},"/team":{title:"Team",type:"team_member"}};
const standard=Object.entries(sections).map(([url,{title}])=>({label:title,url}));
const linked=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
function action(value,label,style="action") {
  const url=publicLink(value);
  return url ? `<a class="${style}" href="${h(url)}">${h(label)}</a>`:"";
}
function layout(context,page) {
  const {pathname,menus,settings}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body>
    <a class="skip" href="#main">Skip to content</a><header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Primary">${menu(menus.header,standard,pathname)}</nav>${action(settings.contact_url,"Start a project","bare")}</header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Footer">${menu(menus.footer,standard,pathname)}</nav></footer></body></html>`;
}
function work(items,type) {
  return items.length ? `<div class="${type==="case_study"?"case-grid":"cards"}">${items.map((entry)=>`<article>
    ${cover(entry,'loading="lazy"')}<div><h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p></div></article>`).join("")}</div>`
    : '<p class="empty">Nothing has been published here yet.</p>';
}
async function home(context) {
  const {cms,settings}=context;
  const [cases,services,team,intro]=await Promise.all([cms.list("case_study",{count:7}),cms.list("service",{count:6}),cms.list("team_member",{count:6}),cms.entry("page","agency-home")]);
  const hero=cases.items.find((entry)=>metadata(entry.meta_json).featured===true) || cases.items[0];
  return {body:`<section class="hero width"><h1>${h(intro?.title || settings.site_title)}</h1><div class="hero-details">
    <p>${h(intro?.excerpt || settings.site_description)}</p>${action(settings.contact_url,"Tell us about your project")}</div></section>
    ${hero ? `<section class="width lead">${cover(hero,'fetchpriority="high"')}<div><h2>${linked(hero)}</h2><p>${h(hero.excerpt)}</p></div></section>`:""}
    <section class="width band"><div class="section-head"><h2>Selected work</h2><a href="/work">All work →</a></div>${work(cases.items.filter((entry)=>entry.id!==hero?.id),"case_study")}</section>
    <section class="width band"><div class="section-head"><h2>Services</h2><a href="/services">All services →</a></div>${work(services.items,"service")}</section>
    <section class="width band"><div class="section-head"><h2>Team</h2><a href="/team">Meet the team →</a></div>${work(team.items,"team_member")}</section>`};
}
async function list(context,{title,type}) {
  const {cms,settings,pathname,searchParams}=context;
  const feed=await cms.recent(type);
  const result=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>${work(result.items,type)}
    ${pager(result,pathname)}${feed.truncated ? '<p class="empty">This view includes up to 200 published entries.</p>' : ""}</section>`};
}
async function detail(context,type,slug) {
  const {cms,settings}=context;
  const entry=await cms.entry(type,slug);
  if(!entry) return null;
  const data=metadata(entry.meta_json);
  const facts=[["Client",data.client],["Scope",data.scope],["Year",data.year]].filter(([,value])=>typeof value==="string" && value.trim());
  const sections=[["Brief",data.brief],["Approach",data.approach],["Outcomes",data.outcomes]].filter(([,value])=>typeof value==="string" && value.trim());
  const images=Array.isArray(data.gallery) ? data.gallery.filter((image)=>image && publicLink(image.src) && typeof image.alt==="string").slice(0,18):[];
  const mail=typeof data.contact_email==="string" && /^[A-Za-z0-9._+\-]{1,64}@[A-Za-z0-9.-]{1,140}\.[A-Za-z]{2,24}$/u.test(data.contact_email)
    ? `<a href="mailto:${h(data.contact_email)}">${h(data.contact_email)}</a>`:"";
  return {...seo(entry,""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>
    ${cover(entry,'fetchpriority="high"')}
    ${facts.length ? `<dl class="facts">${facts.map(([label,value])=>`<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>`:""}
    <div class="prose">${paragraphs(entry.body)}${sections.map(([label,value])=>`<section><h2>${label}</h2>${paragraphs(value)}</section>`).join("")}</div>
    ${images.length ? `<section class="band"><h2>Project gallery</h2><div class="gallery">${images.map(photoCaption).join("")}</div></section>`:""}
    ${mail || (type!=="page" ? action(settings.contact_url,"Start a project"):"")}</article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(Object.hasOwn(sections,pathname)) return list(context,sections[pathname]);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug):null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>This project or page is unavailable.</p><a href="/work">Browse our work</a></section>'});
const unavailable=()=>({title:"Site temporarily unavailable",body:'<section class="width listing"><h1>Site temporarily unavailable</h1><p>Try again shortly to load the studio work.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
