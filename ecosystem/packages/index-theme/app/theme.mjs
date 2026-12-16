import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
import { codeIcon } from "./icon.mjs";

const {entryPath,h,head,menu,metadata,paginate,paragraphs,seo,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const primary=[{label:"Documentation",url:"/docs"},{label:"Versions",url:"/versions"}];
const versionPattern=/^[0-9][a-zA-Z0-9._-]{0,31}$/u;
const versionOf=(entry)=>String(metadata(entry.meta_json).version || "");
const titleLink=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;

function layout(context,page) {
  const {settings,menus,pathname}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body><a class="skip" href="#main">Skip to content</a>
    <header class="mast"><div class="width"><a class="brand" href="/">${codeIcon}${h(settings.site_title)}</a>
      <nav aria-label="Primary">${menu(menus.header,primary,pathname)}</nav></div></header>
    <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><strong>${h(settings.site_title)}</strong>
      <nav aria-label="Footer">${menu(menus.footer,primary,pathname)}</nav></footer></body></html>`;
}

function versionSelect(all,selected) {
  const versions=[...new Set(all.map(versionOf).filter((version)=>versionPattern.test(version)))].sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
  if (!versions.length) return "";
  return `<nav class="versions" aria-label="Documentation versions"><ul>${versions.map((version)=>
    `<li><a href="/docs?version=${encodeURIComponent(version)}"${version===selected?' aria-current="true"':""}>${h(version)}</a></li>`).join("")}</ul></nav>`;
}
function sorted(rows) {
  return [...rows].sort((left,right)=>{
    const a=Number(metadata(left.meta_json).order || 0);
    const b=Number(metadata(right.meta_json).order || 0);
    return (Number.isFinite(a-b) ? a-b : 0) || left.title.localeCompare(right.title);
  });
}
function navTree(entries,selected) {
  const entriesBySlug=new Map(entries.map((entry)=>[entry.slug,entry]));
  const map=Map.groupBy(sorted(entries),(entry)=>{
    const parent=metadata(entry.meta_json).parent_slug;
    if(!entriesBySlug.has(parent)) return "";
    const visited=new Set([entry.slug]);
    let cursor=parent;
    while(entriesBySlug.has(cursor)){
      if(visited.has(cursor)) return "";
      visited.add(cursor);
      cursor=metadata(entriesBySlug.get(cursor).meta_json).parent_slug;
    }
    return parent;
  });
  function group(parent,depth) {
    if (depth>6) return "";
    const items=map.get(parent) || [];
    return items.length ? `<ul>${items.map((item)=>`<li><a href="${entryPath(item)}"${item.slug===selected?' aria-current="page"':""}>${h(item.title)}</a>
      ${group(item.slug,depth+1)}</li>`).join("")}</ul>` : "";
  }
  return `<nav aria-label="Guides">${group("",1)}</nav>`;
}
function toc(sections) {
  return sections.length ? `<nav class="toc" aria-label="On this page"><strong>On this page</strong><ol>${sections.map((section,index)=>
    `<li><a href="#section-${index+1}">${h(section.heading)}</a></li>`).join("")}</ol></nav>` : "";
}
function sectionsFor(data) {
  return Array.isArray(data.sections) ? data.sections.filter((part)=>part && typeof part.heading==="string" && part.heading.trim()).slice(0,20) : [];
}
function textSections(sections) {
  return sections.map((part,index)=>`<section id="section-${index+1}"><h2>${h(part.heading)}</h2>
    ${typeof part.body==="string" ? paragraphs(part.body) : ""}${typeof part.code==="string" ? `<pre tabindex="0" aria-label="Code example"><code>${h(part.code.slice(0,16000))}</code></pre>` : ""}</section>`).join("");
}
function quickList(items) {
  return items.length ? `<ul class="docs-list">${items.map((entry)=>`<li><h3>${titleLink(entry)}</h3><p>${h(entry.excerpt)}</p></li>`).join("")}</ul>`
    : '<p class="empty">No matching guides are available.</p>';
}
function pickVersion(rows,requested,fallback) {
  const available=rows.map(versionOf).filter((value)=>versionPattern.test(value));
  return requested && available.includes(requested) ? requested
    : available.includes(fallback) ? fallback : available.sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0] || "";
}
async function home(context) {
  const [all,intro]=await Promise.all([context.cms.recent("document"),context.cms.entry("page","index-home")]);
  const take=pickVersion(all.items,"",context.settings.docs_version);
  const shortlist=sorted(all.items.filter((entry)=>versionOf(entry)===take || !take)).slice(0,6);
  return {body:`<section class="hero"><div class="width hero-inner"><h1>${h(intro?.title || context.settings.site_title)}</h1>
    <p>${h(intro?.excerpt || context.settings.site_description)}</p>${versionSelect(all.items,take)}
    <a class="button" href="/docs${take ? `?version=${encodeURIComponent(take)}`:""}">Start reading</a></div></section>
    <section class="width band"><h2>Start with a guide</h2>${quickList(shortlist)}</section>`};
}
async function catalog(context,versionsOnly=false) {
  const {cms,searchParams,settings}=context;
  const all=await cms.recent("document");
  const selected=pickVersion(all.items,searchParams.get("version"),settings.docs_version);
  const query=(searchParams.get("q") || "").trim().slice(0,200);
  const eligible=sorted(all.items.filter((entry)=>versionOf(entry)===selected || !selected));
  const results=paginate(eligible.filter((entry)=>!query || `${entry.title} ${entry.excerpt}`.toLowerCase().includes(query.toLowerCase())),
    searchParams.get("page"),settings.page_size);
  const title=versionsOnly ? "Documentation versions" : "Find a guide";
  const form=`<form role="search" action="/docs"><label for="query">Search titles and summaries</label><div class="search">
    <input id="query" name="q" type="search" value="${h(query)}" maxlength="200">
    <input type="hidden" name="version" value="${h(selected)}"><button>Search</button></div></form>`;
  function pageLink(target) {
    const params=new URLSearchParams({version:selected});
    if(query) params.set("q",query);
    if(target>1) params.set("page",String(target));
    return `/docs?${h(params.toString())}`;
  }
  return {title,robots:query ? "noindex,follow" : "",body:`<section class="width listing"><h1>${title}</h1>${versionSelect(all.items,selected)}
    ${versionsOnly ? "" : form}<div class="doc-shell">${navTree(eligible)}<div><h2>Documentation${selected? ` · ${h(selected)}`:""}</h2>
    ${quickList(results.items)}${results.page>1 || results.more ? `<nav class="pager" aria-label="Guide pages">
      ${results.page>1 ? `<a href="${pageLink(results.page-1)}">Previous</a>`:""}${results.more ? `<a href="${pageLink(results.page+1)}">Next</a>`:""}</nav>`:""}
    ${all.truncated ? '<p class="empty">This catalog covers up to 200 recently published guides.</p>' : ""}</div></div></section>`};
}
async function detail(context,type,slug) {
  const {cms}=context;
  const entry=await cms.entry(type,slug);
  if(!entry) return null;
  const data=metadata(entry.meta_json);
  if(type==="page") return {...seo(entry,""),body:`<article class="width listing"><h1>${h(entry.title)}</h1><div class="prose">${paragraphs(entry.body)}</div></article>`};
  const all=await cms.recent("document");
  const current=all.items.filter((row)=>versionOf(row)===versionOf(entry));
  const related=Array.isArray(data.related_slugs) ? current.filter((row)=>data.related_slugs.includes(row.slug)).slice(0,8) : [];
  const sections=sectionsFor(data);
  return {...seo(entry,""),body:`<div class="width listing">
    ${versionSelect(all.items,versionOf(entry))}<div class="doc-shell">${navTree(current,slug)}<article class="guide">
    <header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>${toc(sections)}
    <div class="prose">${paragraphs(entry.body)}${textSections(sections)}</div>
    ${related.length ? `<section><h2>Related guides</h2>${quickList(related)}</section>` : ""}</article></div></div>`};
}
async function page(context) {
  const {pathname}=context;
  if(pathname==="/") return home(context);
  if(pathname==="/docs") return catalog(context);
  if(pathname==="/versions") return catalog(context,true);
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname===`/${type}/${slug}` ? detail(context,type,slug) : null;
}
const missing=()=>({title:"Guide not found",body:'<div class="width listing"><h1>Guide not found</h1><p>This guide may have moved or been unpublished.</p><a href="/docs">Find a guide</a></div>'});
const unavailable=()=>({title:"Docs temporarily unavailable",body:'<div class="width listing"><h1>Docs temporarily unavailable</h1><p>Try again shortly to load the guides.</p><a href="/">Return to documentation</a></div>'});
export const theme={manifest,layout,page,missing,unavailable};
