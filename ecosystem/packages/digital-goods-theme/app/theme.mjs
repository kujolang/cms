import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {link,makeTheme} from "./store.mjs";

const {cover,entryPath,h,metadata,publicLink,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const configuredRoutes=[
  {
    "path": "/shop",
    "type": "product",
    "title": "Software",
    "search": true
  },
  {
    "path": "/releases",
    "type": "release_note",
    "title": "Releases"
  }
];
const art=`<svg viewBox="0 0 595 394" role="img" aria-label="Illustrated interface showing collected notes and a draft"><rect width="595" height="394" rx="15" fill="#1b3040" stroke="#658594" stroke-width="3"/><rect x="20" y="21" width="555" height="347" rx="10" fill="#101c29"/><path d="M20 70h555M185 71v296" stroke="#50646e" stroke-width="2"/><circle cx="49" cy="46" r="7" fill="#75d2b5"/><circle cx="72" cy="46" r="7" fill="#b7ccd3"/><circle cx="95" cy="46" r="7" fill="#b7ccd3"/><rect x="36" y="100" width="130" height="37" rx="5" fill="#234b48"/><path d="M49 118h99M50 169h90m-90 53h69m-69 53h85m-85 53h77" stroke="#87aeb0" stroke-width="7" stroke-linecap="round"/><path d="M220 118h202m-202 34h97" stroke="#7ce3c5" stroke-width="11" stroke-linecap="round"/><path d="M220 208h309m-309 29h251m-251 29h285m-285 29h174m-174 29h211" stroke="#648391" stroke-width="5" stroke-linecap="round"/></svg>`;

function factList(rows) {
  const facts=rows.filter(([,value])=>typeof value==="string"&&value);
  return facts.length?`<dl class="facts">${facts.map(([label,value])=>`<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>`:"";
}

const routes=configuredRoutes;
async function home({cms,settings},cards) {
  const [intro,apps,releases]=await Promise.all([cms.entry("page","digital-goods-home"),cms.list("product",{count:6}),cms.list("release_note",{count:4})]);
  return `<section class="hero"><div class="width hero-interior"><div><h1>${h(intro?.title||settings.site_title)}</h1><p>${h(intro?.excerpt||settings.site_description)}</p>${link("/shop","Browse software")}</div>${(intro&&cover(intro,'fetchpriority="high"'))||art}</div></section>
    <section class="width band"><h2>Software catalog</h2>${cards(apps.items)}</section>
    <section class="width band release-band"><h2>Latest updates</h2>${cards(releases.items)}</section>`;
}
async function details(entry,{cms,settings}) {
  const data=metadata(entry.meta_json);
  if (entry.content_type_key==="product") return `${factList([["Version",data.version],["Platforms",data.platforms],["License",data.license]])}
    <div class="actions">${link(data.docs_url,"Documentation","text-link")}${link(settings.library_url,"Open download library","text-link")}</div>
    ${publicLink(settings.library_url)?"<p>Sign in to access downloads from eligible purchases.</p>":""}`;
  if (entry.content_type_key!=="release_note") return "";
  const app=typeof data.product_slug==="string"&&slugPattern.test(data.product_slug)?await cms.entry("product",data.product_slug):null;
  return `${factList([["Version",data.version]])}${app?link(entryPath(app),"View software","text-link"):""}`;
}

export const theme=makeTheme(manifest,{routes,home,details,kind:"digital"});
