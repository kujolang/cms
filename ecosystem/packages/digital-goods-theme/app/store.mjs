import { documentLanguage } from "../kit.mjs";
import {kit} from "../kit.mjs";

const {cover,entryPath,h,head,menu,metadata,paginate,paragraphs,publicLink,seo,slugPattern}=kit;
const skuPattern=/^[a-z0-9][a-z0-9_-]{1,63}$/u;
const currencies=new Set(["USD","CAD","EUR","GBP"]);

function product(entry,kind) {
  const contract=metadata(entry.meta_json).commerce;
  if (!skuPattern.test(entry.slug) || contract?.schema!=="kujo.cms.commerce.product/v1" ||
    contract.kind!==kind || !currencies.has(contract.currency) || !Array.isArray(contract.variants) ||
    !contract.variants.length || contract.variants.length>25) return null;
  const keys=new Set();
  for (const variant of contract.variants) {
    if (!variant || typeof variant.sku!=="string" || !skuPattern.test(variant.sku) ||
      keys.has(variant.sku) || typeof variant.label!=="string" || !variant.label.trim() ||
      variant.label.length>120 || !Number.isSafeInteger(variant.price_minor) ||
      variant.price_minor<1 || variant.price_minor>100_000_000) return null;
    keys.add(variant.sku);
  }
  return contract;
}

export function link(value,text,className="button") {
  const url=publicLink(value);
  return url? `<a class="${className}" href="${h(url)}">${h(text)}</a>` : "";
}

function cost(cents,currency) {
  return new Intl.NumberFormat("en-US",{style:"currency",currency}).format(cents/100);
}

function products(entries,kind) {
  if (!entries.length) return '<p class="empty">There are no published listings here yet.</p>';
  return `<div class="products">${entries.map((entry)=>{
    const contract=entry.content_type_key==="product"?product(entry,kind):null;
    const minimum=contract&&Math.min(...contract.variants.map((value)=>value.price_minor));
    return `<article>${cover(entry,'loading="lazy"')}<div><h3><a href="${entryPath(entry)}">${h(entry.title)}</a></h3>
    <p>${h(entry.excerpt)}</p>${contract?`<p class="price">${contract.variants.length>1?"From ":""}${h(cost(minimum,contract.currency))}</p>`:""}</div></article>`;
  }).join("")}</div>`;
}

function purchase(entry,context,kind) {
  const contract=product(entry,kind);
  if (!contract) return "";
  const options=contract.variants;
  const selected=options.find(({sku})=>sku===context.searchParams.get("sku"))||options[0];
  const order={product:entry.slug,sku:selected.sku,title:entry.title.slice(0,200),label:selected.label};
  return `${options.length>1?`<form method="get"><label>Option <select name="sku">${options.map((value)=>
    `<option value="${h(value.sku)}"${value===selected?" selected":""}>${h(value.label)}</option>`).join("")}</select></label> <button>Show option</button></form>`:""}
    <p class="price">${h(cost(selected.price_minor,contract.currency))}</p>
    <button class="button" type="button" data-add="${h(JSON.stringify(order))}">Add to cart</button><p data-cart-status role="status"></p>
    <noscript><p>Enable JavaScript to add this item to your cart.</p></noscript>`;
}

function cart(context) {
  const url=publicLink(context.settings.checkout_path,false);
  return {title:"Your cart",robots:"noindex,follow",body:`<section class="width listing cart"><h1>Your cart</h1>
    <p data-cart-empty>Your cart is empty.</p><ul data-cart-list></ul><p data-cart-status role="status"></p>
    <p>Your selections are saved in this browser. Checkout confirms current prices and availability.</p>
    ${url?`<form method="post" action="${h(url)}" data-checkout><input type="hidden" name="cart" value="">
      <button class="button" disabled>Continue to checkout</button></form>`:'<p>Checkout is unavailable.</p>'}
    ${link("/shop","Continue shopping","text-link")}</section>`};
}

function pagination(result,path,query) {
  const href=(page)=>{
    const search=new URLSearchParams(query);
    if (page>1) search.set("page",String(page));
    return h(`${path}${search.size?`?${search}`:""}`);
  };
  if (result.page===1&&!result.more) return "";
  return `<nav class="pager" aria-label="Results pages">${result.page>1?`<a href="${href(result.page-1)}">Previous page</a>`:""}
    ${result.more?`<a href="${href(result.page+1)}">Next page</a>`:""}</nav>`;
}

function filters(path,feed,params) {
  const q=(params.get("q")||"").trim().slice(0,90);
  const labels=new Map();
  for (const entry of feed.items) {
    const {category,category_label}=metadata(entry.meta_json);
    if (typeof category==="string"&&slugPattern.test(category)) labels.set(category,typeof category_label==="string"?category_label.slice(0,100):category.replaceAll("-"," "));
  }
  const category=labels.has(params.get("category"))?params.get("category"):"";
  const query=new URLSearchParams();
  if (q) query.set("q",q);
  if (category) query.set("category",category);
  const keyword=q.toLocaleLowerCase("en-US");
  const items=feed.items.filter((entry)=>{
    const data=metadata(entry.meta_json);
    return (!category||category===data.category)&&(!keyword||[entry.title,entry.excerpt,data.category_label]
      .filter((value)=>typeof value==="string").some((value)=>value.toLocaleLowerCase("en-US").includes(keyword)));
  });
  const form=`<form class="filters" action="${path}" method="get"><label>Search <input type="search" name="q" value="${h(q)}" maxlength="90"></label>
    <label>Category <select name="category"><option value="">All categories</option>${[...labels].sort((a,b)=>a[1].localeCompare(b[1])).map(([key,label])=>
      `<option value="${h(key)}"${key===category?" selected":""}>${h(label)}</option>`).join("")}</select></label><button class="button">Find listings</button></form>`;
  return {form,items,query:query.toString()};
}

export function makeTheme(manifest,profile) {
  const {routes,home,details,kind}=profile;
  const customPages=Object.fromEntries(routes.map(({path,...entry})=>[path,entry]));
  const primary=routes.map(({path,title})=>({label:title,url:path}));
  const cartEnabled=Boolean(kind);
  function layout(context,page) {
    const {settings,menus,pathname}=context;
    return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}${cartEnabled?'<script type="module" src="/assets/cart.js"></script>':""}</head>
      <body><a class="skip" href="#main">Skip to content</a><header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a>
      <nav aria-label="Main">${menu(menus.header,primary,pathname)}</nav><div class="actions">${link(settings.account_url,"Account","text-link")}
      ${cartEnabled?link("/cart","Cart","text-link"):""}</div></header><main id="main" tabindex="-1">${page.body}</main>
      <footer class="foot width"><strong>${h(settings.site_title)}</strong><nav aria-label="Footer">${menu(menus.footer,primary,pathname)}</nav></footer></body></html>`;
  }
  async function listing(context,route) {
    const {pathname,cms,searchParams,settings}=context;
    const feed=await cms.recent(route.type);
    const filtered=route.search?filters(pathname,feed,searchParams):{items:feed.items,form:"",query:""};
    const result=paginate(filtered.items,searchParams.get("page"),settings.page_size);
    return {title:route.title,body:`<section class="width listing"><h1>${h(route.title)}</h1>${filtered.form}
      <h2 class="sr">Results</h2>${products(result.items,kind)}${pagination(result,pathname,filtered.query)}
      ${feed.truncated?'<p class="empty">This view searches up to 200 published entries.</p>':""}</section>`};
  }
  async function page(context) {
    const {pathname,cms}=context;
    if (pathname==="/") return {body:await home(context,(entries)=>products(entries,kind))};
    if (cartEnabled&&pathname==="/cart") return cart(context);
    if (Object.hasOwn(customPages,pathname)) return listing(context,customPages[pathname]);
    const [,type,slug]=pathname.split("/");
    if (!manifest.content_types.includes(type)||!slugPattern.test(slug||"")||pathname!==`/${type}/${slug}`) return null;
    const entry=await cms.entry(type,slug);
    if (!entry) return null;
    const article=await details(entry,context,(entries)=>products(entries,kind));
    return {...seo(entry,""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p></header>
      ${cover(entry,'fetchpriority="high"')}${kind&&type==="product"?purchase(entry,context,kind):""}
      <div class="prose">${paragraphs(entry.body)}</div>${article}</article>`};
  }
  const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><a href="/">Return home</a></section>'});
  const unavailable=()=>({title:"Store unavailable",body:'<section class="width listing"><h1>Listings temporarily unavailable</h1><a href="/">Return home</a></section>'});
  return {manifest,layout,page,missing,unavailable};
}
