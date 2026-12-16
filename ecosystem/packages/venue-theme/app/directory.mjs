import { documentLanguage } from "../kit.mjs";
import { kit } from "../kit.mjs";

const {cover,entryPath,h,head,menu,metadata,paginate,pager,paragraphs,publicLink,published,seo,slugPattern}=kit;

export function professionalTheme(manifest,config) {
  const links=config.collections.map(({path,title})=>({label:title,url:path}));
  const navItems=links.filter(({url})=>!config.hideFromPrimary.includes(url));
  const definition=Object.fromEntries(config.collections.map((collection)=>[collection.path,collection]));
  const anchor=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;
  const action=(destination,label,variant="action")=>{
    const url=publicLink(destination);
    return url?`<a class="${variant}" href="${h(url)}">${h(label)}</a>`:"";
  };

  function layout(context,page) {
    const {settings,menus,pathname}=context;
    return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}</head><body>
      <a class="skip" href="#main">Skip to content</a><header class="mast"><div class="width mast-inner">
      <a class="brand" href="/">${h(settings.site_title)}</a><nav aria-label="Primary">${menu(menus.header,navItems,pathname)}</nav>
      ${action(settings[config.actionKey],config.navAction,"nav-action")}</div></header>
      <main id="main" tabindex="-1">${page.body}</main><footer class="foot"><div class="width foot-inner">
      <strong>${h(settings.site_title)}</strong><nav aria-label="Footer">${menu(menus.footer,links,pathname)}</nav>
      ${settings.site_disclaimer?`<p>${h(settings.site_disclaimer)}</p>`:""}</div></footer></body></html>`;
  }

  function cards(items,collection,settings) {
    if(collection.render && items.length)return collection.render(items,{settings,anchor,action});
    if(!items.length)return '<p class="empty">No entries have been published here yet.</p>';
    if(collection.format==="faq") return `<div class="faq">${items.map((entry)=>
      `<details><summary>${h(entry.title)}</summary>${paragraphs(entry.body||entry.excerpt)}</details>`).join("")}</div>`;
    return `<ul class="entries ${collection.format}">${items.map((entry)=>{
      const data=metadata(entry.meta_json);
      const note=collection.noteField && data[collection.noteField];
      return `<li>${collection.format==="people"?cover(entry,'loading="lazy"'):""}<div><h3>${anchor(entry)}</h3>
      <p>${h(entry.excerpt)}</p>${note?`<p class="entry-note">${h(note)}</p>`:collection.format==="resources"?published(entry):""}</div></li>`;
    }).join("")}</ul>`;
  }

  function section(collection,items,settings) {
    return `<section class="band ${collection.sectionClass||""}"><div class="width"><div class="section-heading">
    <h2>${h(collection.title)}</h2><a href="${h(collection.path)}">View all →</a></div>${cards(items,collection,settings)}</div></section>`;
  }

  async function entryList(context,collection,limitOverride) {
    const {cms}=context;
    const options=collection.format==="faq"?{fields:"id,title,slug,status,content_type_key,excerpt,body"}:{};
    return limitOverride?cms.list(collection.type,{...options,count:limitOverride}):cms.recent(collection.type,options);
  }

  async function home(context) {
    const {cms,settings}=context;
    const [intro,...streams]=await Promise.all([cms.entry("page",config.introSlug),...config.collections.map((entry)=>entryList(context,entry,6))]);
    const render=(path)=>{
      const i=config.collections.findIndex((entry)=>entry.path===path);
      return section(config.collections[i],streams[i].items,settings);
    };
    return {body:config.home({
      intro,settings,cover,action,render,sections:config.collections.map((entry)=>render(entry.path)).join(""),
    })};
  }

  async function archive(context,collection) {
    const {searchParams,settings,pathname}=context;
    const stream=await entryList(context,collection);
    const entries=collection.order ? collection.order(stream.items) : stream.items;
    const result=paginate(entries,searchParams.get("page"),settings.page_size);
    return {title:collection.title,body:`<section class="width listing"><h1>${h(collection.title)}</h1>
      <h2 class="sr">Published entries</h2>${cards(result.items,collection,settings)}${pager(result,pathname)}
      ${stream.truncated?'<p class="empty">This view includes up to 200 published entries.</p>':""}</section>`};
  }

  async function details(context,type,slug) {
    const {cms,settings}=context;
    const entry=await cms.entry(type,slug);
    if(!entry)return null;
    const data=metadata(entry.meta_json);
    const extra=await config.details({context,entry,data,anchor,action});
    const email=typeof data.contact_email==="string"&&/^[A-Za-z0-9._+\-]{1,64}@[A-Za-z0-9.-]{1,140}\.[A-Za-z]{2,24}$/u.test(data.contact_email)
      ?`<a href="mailto:${h(data.contact_email)}">${h(data.contact_email)}</a>`:"";
    const destination=config.entryAction ? config.entryAction(entry,data,settings) : publicLink(data.action_url)||settings[config.actionKey];
    return {...seo(entry,type==="article"?"Article":""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1>
      <p class="deck">${h(entry.excerpt)}</p></header>${cover(entry)}<div class="prose">${paragraphs(entry.body)}</div>
      ${extra||""}${email||((type!=="page"||destination!==context.pathname)?action(destination,config.mainAction):"")}</article>`};
  }

  async function page(context){
    const {pathname}=context;
    if(pathname==="/")return home(context);
    if(Object.hasOwn(definition,pathname))return archive(context,definition[pathname]);
    const [,type,slug]=pathname.split("/");
    return manifest.content_types.includes(type)&&slugPattern.test(slug||"")&&pathname===`/${type}/${slug}`?details(context,type,slug):null;
  }
  const missing=()=>({title:"Page not found",body:`<section class="width listing"><h1>Page not found</h1><p>This page is unavailable.</p>
    <a href="${config.collections[0].path}">Browse ${h(config.collections[0].title.toLowerCase())}</a></section>`});
  const unavailable=()=>({title:"Website temporarily unavailable",body:'<section class="width listing"><h1>Website temporarily unavailable</h1><p>Try again shortly to load current information.</p><a href="/">Return home</a></section>'});
  return {manifest,layout,page,missing,unavailable};
}
