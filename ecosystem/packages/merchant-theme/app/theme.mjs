import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {link,makeTheme} from "./store.mjs";

const {cover,entryPath,h,metadata,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const configuredRoutes=[
  {
    "path": "/shop",
    "type": "product",
    "title": "Objects",
    "search": true
  },
  {
    "path": "/collections",
    "type": "collection",
    "title": "Collections"
  },
  {
    "path": "/makers",
    "type": "artisan",
    "title": "Makers"
  }
];
const art=`<svg viewBox="0 0 500 550" role="img" aria-label="Original illustration of a pale stoneware bowl"><defs><pattern id="grain" width="17" height="17" patternUnits="userSpaceOnUse"><circle cx="2" cy="7" r="1.3" fill="#9c704f"/><circle cx="14" cy="12" r=".8" fill="#b78e73"/></pattern></defs><rect width="500" height="550" fill="#ead5be"/><path d="M74 418c57-45 292-45 355 0 48 47-393 47-355 0" fill="#bc997a"/><path d="M47 272q32 162 196 169 172-7 210-169z" fill="#bd7959" stroke="#6a4c3f" stroke-width="4"/><path d="M47 272q32 162 196 169 172-7 210-169z" fill="url(#grain)"/><ellipse cx="250" cy="274" rx="203" ry="68" fill="#e3bb9a" stroke="#6a4c3f" stroke-width="5"/><ellipse cx="250" cy="280" rx="169" ry="44" fill="#c88b67"/><path d="M81 280q172 64 339 0" fill="none" stroke="#ead0aa" stroke-width="4"/></svg>`;

function factList(rows) {
  const facts=rows.filter(([,value])=>typeof value==="string"&&value);
  return facts.length?`<dl class="facts">${facts.map(([label,value])=>`<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>`:"";
}

const routes=configuredRoutes;
async function home({cms,settings},cards) {
  const [intro,collections,makers,objects]=await Promise.all([cms.entry("page","merchant-home"),cms.list("collection",{count:6}),cms.list("artisan",{count:4}),cms.list("product",{count:6})]);
  const spotlight=collections.items.find((row)=>metadata(row.meta_json).featured===true)||collections.items[0];
  return `<section class="width hero">${(intro&&cover(intro,'fetchpriority="high"'))||art}<header><h1>${h(intro?.title||settings.site_title)}</h1><p>${h(intro?.excerpt||settings.site_description)}</p>${link("/collections","View selected collections")}</header></section>
    ${spotlight?`<section class="width spotlight"><div><h2>${h(spotlight.title)}</h2><p>${h(spotlight.excerpt)}</p></div>${link(entryPath(spotlight),"Explore the collection","text-link")}</section>`:""}
    <section class="width band"><h2>Objects</h2>${cards(objects.items)}</section><section class="width band"><h2>Meet the makers</h2>${cards(makers.items)}</section>`;
}
async function details(entry,{cms},cards) {
  const data=metadata(entry.meta_json);
  if (entry.content_type_key==="product") {
    const maker=typeof data.artisan_slug==="string"&&slugPattern.test(data.artisan_slug)?await cms.entry("artisan",data.artisan_slug):null;
    const facts=[["Materials",data.materials],["How it is made",data.method],["Care",data.care]].filter(([,value])=>typeof value==="string"&&value);
    return `${maker?`<p>Made by ${link(entryPath(maker),maker.title,"text-link")}</p>`:""}${factList(facts)}`;
  }
  const relation={artisan:"artisan_slug",collection:"collection_slug"}[entry.content_type_key];
  if (!relation) return "";
  const related=(await cms.recent("product")).items.filter((row)=>metadata(row.meta_json)[relation]===entry.slug);
  return `${factList([["Studio",data.studio],["Region",data.region]])}<section class="band"><h2>Objects</h2>${cards(related)}</section>`;
}

export const theme=makeTheme(manifest,{routes,home,details,kind:"physical"});
