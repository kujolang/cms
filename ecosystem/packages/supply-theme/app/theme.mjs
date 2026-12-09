import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {link,makeTheme} from "./store.mjs";

const {cover,h,metadata}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const configuredRoutes=[
  {
    "path": "/shop",
    "type": "product",
    "title": "Shop",
    "search": true
  },
  {
    "path": "/categories",
    "type": "product_category",
    "title": "Categories"
  }
];
const art=`<svg viewBox="0 0 570 415" role="img" aria-label="Illustration of a canvas roll holding workshop tools"><rect width="570" height="415" fill="#dedac9"/><path d="M51 71h468v276H51z" fill="#b78252" stroke="#302c23" stroke-width="7"/><path d="M55 205h460v141H55z" fill="#c99865" stroke="#302c23" stroke-width="6"/><path d="M141 205v141m88-141v141m109-141v141m88-141v141" stroke="#5a4930" stroke-width="5" stroke-dasharray="5 7"/><path d="M93 200v-99m0 20h25m73 80v-51l-20-30 16-13 26 12-1 39v43m64 0v-81l14-23 13 23v81m70 0v-68l-19-20 25-26 16 23-11 29v62m72 0v-57h26v57" fill="none" stroke="#302c23" stroke-width="10" stroke-linecap="round"/><path d="M45 306h486v19H45z" fill="#34382e" opacity=".85"/></svg>`;

const routes=configuredRoutes;
async function home({cms,settings},cards) {
  const [intro,categories,feed]=await Promise.all([cms.entry("page","supply-home"),cms.list("product_category",{count:8}),cms.list("product",{count:6})]);
  return `<section class="width hero"><div><h1>${h(intro?.title||settings.site_title)}</h1><p>${h(intro?.excerpt||settings.site_description)}</p>${link("/shop","Shop all gear")}</div>${(intro&&cover(intro,'fetchpriority="high"'))||art}</section>
    <section class="width band categories"><h2>Shop by category</h2>${cards(categories.items)}</section>
    <section class="width band"><h2>In the shop</h2>${cards(feed.items)}</section>
    <aside class="width supportive">${link("/page/supply-delivery","Delivery and returns","text-link")}</aside>`;
}
async function details(entry,{cms},cards) {
  if (entry.content_type_key!=="product_category") return "";
  const related=(await cms.recent("product")).items.filter((row)=>metadata(row.meta_json).category===entry.slug);
  return `<section class="band"><h2>Products in this category</h2>${cards(related)}</section>`;
}

export const theme=makeTheme(manifest,{routes,home,details,kind:"physical"});
