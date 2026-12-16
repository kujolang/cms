import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
const {entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,published,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const standard=[{label:"Issue archive",url:"/issues"},{label:"About",url:"/page/about-signal"}];
const linked=(item)=>`<a href="${entryPath(item)}">${h(item.title)}</a>`;
function link(value,label,style="button") {
  const href=publicLink(value);
  return href ? `<a class="${style}" href="${h(href)}">${h(label)}</a>`:"";
}
function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Primary">${menu(menus.header,standard,pathname)}</nav>
    ${link(settings.newsletter_url,"Subscribe","small-button")}</header><main id="main" tabindex="-1">${page.body}</main>
    <footer class="foot width"><a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Footer">${menu(menus.footer,standard,pathname)}</nav></footer></body></html>`;
}
function issues(items) {
  return items.length ? `<ol class="issues">${items.map((item)=>`<li>${published(item)}<div><h3>${linked(item)}</h3><p>${h(item.excerpt)}</p></div></li>`).join("")}</ol>`
    : '<p class="empty">Issues will appear here when published.</p>';
}
async function home(context) {
  const {cms,settings}=context;
  const {items}=await cms.list("issue",{count:12});
  const lead=items.find((item)=>metadata(item.meta_json).featured===true) || items[0];
  return {body:`<section class="width intro"><div class="intro-inner"><h1>${h(settings.site_title)}</h1><p>${h(settings.site_description)}</p>
    <div class="actions">${link(settings.newsletter_url,"Subscribe")}${link("/issues","Read past issues","bare")}</div></div></section>
    ${lead ? `<section class="width band"><h2>Featured edition</h2><article class="letter">
      ${published(lead)}<h3>${linked(lead)}</h3><p>${h(lead.excerpt)}</p><a href="${entryPath(lead)}">Read the edition →</a></article></section>`:""}
    <section class="width band"><h2>Issue archive</h2>${issues(items.filter((item)=>item.id!==lead?.id).slice(0,6))}</section>`};
}
async function archive(context) {
  const {cms,searchParams,pathname,settings}=context;
  const feed=await cms.recent("issue");
  const result=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title:"Issue archive",body:`<section class="width listing"><h1>Issue archive</h1><h2 class="sr">Published issues</h2>
    ${issues(result.items)}${pager(result,pathname)}${feed.truncated ? '<p class="empty">This view contains up to 200 issues.</p>':""}</section>`};
}
async function detail(context,type,slug) {
  const entry=await context.cms.entry(type,slug);
  if(!entry) return null;
  const {settings}=context;
  const data=metadata(entry.meta_json);
  const gated=type==="issue" && data.members_only===true;
  return {...seo(entry,""),...(gated && {robots:"noindex,follow"}),body:`<article class="width detail">
    <header>${type==="issue"?published(entry):""}<h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>
    ${gated ? `<section class="gate"><h2>Continue in the subscriber edition</h2><p>Your newsletter provider checks paid membership.</p>
      ${link(publicLink(data.member_url) || settings.member_url,"Open subscriber account")}</section>`:`<div class="prose">${paragraphs(entry.body)}</div>`}
    ${type==="issue" ? '<a href="/issues">← All issues</a>':""}</article>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(pathname==="/issues") return archive(context);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug):null;
}
const missing=()=>({title:"Issue not found",body:'<section class="width listing"><h1>Issue not found</h1><p>This issue or page is unavailable.</p><a href="/issues">Browse issues</a></section>'});
const unavailable=()=>({title:"Newsletter unavailable",body:'<section class="width listing"><h1>Newsletter unavailable</h1><p>Try again shortly to read published issues.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
