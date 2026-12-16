import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";

const {cover,date,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const nav=[
  {label:"Membership",url:"/membership"},{label:"Resources",url:"/resources"},
  {label:"Discussions",url:"/discussion-board"},{label:"Community events",url:"/community"},
];
const linked=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
const isGated=(entry)=>{
  const data=metadata(entry.meta_json);
  return data.requires_membership===true || data.member_thread===true;
};
function action(value,text,style="button") {
  const url=publicLink(value);
  return url ? `<a href="${h(url)}" class="${style}">${h(text)}</a>` : "";
}

function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast"><div class="width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Main navigation">${menu(menus.header,nav,pathname)}</nav>
    ${action(settings.account_url,"Member account","account")}</div></header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><a class="brand" href="/">${h(settings.site_title)}</a>
    <nav aria-label="Footer">${menu(menus.footer,nav.slice(0,3),pathname)}</nav></footer></body></html>`;
}

const eventFormat=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
function teaser(entry) {
  const data=metadata(entry.meta_json);
  const event=date(data.event_start);
  return `<li>${event ? `<time datetime="${event.toISOString()}">${eventFormat.format(event)}</time>` : ""}
    <h3>${linked(entry)}</h3><p>${h(entry.excerpt)}</p>${isGated(entry) ? '<span class="restricted">Members only</span>' : ""}</li>`;
}
function teasers(items) {
  return items.length ? `<ul class="teasers">${items.map(teaser).join("")}</ul>` : '<p class="empty">Nothing has been published in this collection yet.</p>';
}

function benefitList(value) {
  return Array.isArray(value) ? value.filter((item)=>typeof item === "string" && item.trim() && item.length<=100).slice(0,24) : [];
}
function tierComparison(tiers,settings) {
  if (!tiers.length) return '<p class="empty">Membership tiers will be available when published.</p>';
  const columns=tiers.slice(0,6).map((entry)=>({entry,data:metadata(entry.meta_json)}));
  const benefits=[...new Set(columns.flatMap(({data})=>benefitList(data.benefits)))].slice(0,24);
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="Membership comparison"><table><caption>Compare membership tiers</caption>
    <thead><tr><th scope="col">Included benefit</th>${columns.map(({entry})=>`<th scope="col">${linked(entry)}</th>`).join("")}</tr></thead>
    <tbody>${benefits.map((benefit)=>`<tr><th scope="row">${h(benefit)}</th>${columns.map(({data})=>
      `<td>${benefitList(data.benefits).includes(benefit) ? "Included" : "—"}</td>`).join("")}</tr>`).join("")}
      <tr><th scope="row">Price</th>${columns.map(({data})=>`<td>${h(data.price_label || "See tier details")}</td>`).join("")}</tr>
      <tr><th scope="row">Get started</th>${columns.map(({entry,data})=>`<td>${
        action(publicLink(data.join_url) || settings.join_url,`Join ${entry.title}`) || action(entryPath(entry),"Tier details","link-button")
      }</td>`).join("")}</tr></tbody></table></div>`;
}

async function home(context) {
  const {settings,cms}=context;
  const [intro,tiers,resources,discussions,events]=await Promise.all([
    cms.entry("page","collective-home"),cms.list("membership_tier",{count:6}),cms.list("resource",{count:6}),
    cms.list("discussion",{count:5}),cms.list("community_event",{count:4}),
  ]);
  return {body:`<section class="hero"><div class="width hero-inner">${intro ? cover(intro,'fetchpriority="high"') : ""}
    <div><h1>${h(intro?.title || settings.site_title)}</h1><p>${h(intro?.excerpt || settings.site_description)}</p>
    <div class="actions">${action(settings.join_url,"Join the community")}${action("/membership","Explore membership","link-button")}</div></div></div></section>
    <section class="width band"><h2>Membership</h2>${tierComparison(tiers.items,settings)}</section>
    <div class="width room"><section class="band"><h2>From the resource library</h2>${teasers(resources.items)}</section>
    <section class="band"><h2>Member conversations</h2>${teasers(discussions.items)}</section></div>
    <section class="width band"><div class="section-head"><h2>Community events</h2>${action(settings.community_url,"Open community","link-button")}</div>${teasers(events.items)}</section>`};
}

const destinations={
  "/resources":{type:"resource",title:"Resource library"},
  "/discussion-board":{type:"discussion",title:"Discussion board"},
  "/community":{type:"community_event",title:"Community events"},
};
async function list(context,{type,title}) {
  const {cms,pathname,settings,searchParams}=context;
  const feed=await cms.recent(type);
  const result=paginate(feed.items,searchParams.get("page"),settings.page_size);
  return {title,body:`<section class="width listing"><h1>${h(title)}</h1><h2 class="sr">Published entries</h2>
    ${teasers(result.items)}${pager(result,pathname)}${feed.truncated ? '<p class="empty">This view contains up to 200 entries.</p>' : ""}</section>`};
}

async function detail(context,type,slug) {
  const {cms,settings}=context;
  const entry=await cms.entry(type,slug);
  if (!entry) return null;
  const data=metadata(entry.meta_json);
  const gated=isGated(entry);
  const account=publicLink(data.member_url) || publicLink(settings.account_url) || publicLink(settings.community_url);
  return {...seo(entry,""),...(gated && {robots:"noindex,follow"}),body:`<article class="width detail">
    <header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>${gated
    ? `<section class="gate"><h2>Continue with your membership</h2><p>This resource opens in the community's authenticated member area.</p>
      ${action(account,"Open member account")}${action(settings.join_url,"Learn how to join","link-button")}</section>`
    : `${cover(entry)}<div class="prose">${paragraphs(entry.body)}</div>${type === "membership_tier"
      ? `<p class="tier-price">${h(data.price_label)}</p>${action(publicLink(data.join_url) || settings.join_url,"Choose membership")}`
      : action(data.registration_url,"Register")}`}</article>`};
}

async function page(context) {
  const {pathname}=context;
  if (pathname === "/") return home(context);
  if (pathname === "/membership") {
    const tiers=await context.cms.list("membership_tier",{count:6});
    return {title:"Membership",body:`<section class="width listing"><h1>Membership</h1>${tierComparison(tiers.items,context.settings)}</section>`};
  }
  if (Object.hasOwn(destinations,pathname)) return list(context,destinations[pathname]);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname === `/${type}/${slug}`
    ? detail(context,type,slug) : null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>This community page is unavailable.</p><a href="/resources">View available resources</a></section>'});
const unavailable=()=>({title:"Community site unavailable",body:'<section class="width listing"><h1>Community site unavailable</h1><p>Try again shortly to load public resources.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
