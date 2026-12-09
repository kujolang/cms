import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {link,makeTheme} from "./store.mjs";

const {cover,entryPath,h,metadata,publicLink,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const configuredRoutes=[
  {
    "path": "/vendors",
    "type": "vendor",
    "title": "Vendors",
    "search": true
  },
  {
    "path": "/listings",
    "type": "product_listing",
    "title": "Listings",
    "search": true
  }
];
const art=`<svg viewBox="0 0 650 400" role="img" aria-label="Illustration of three striped stalls under a market canopy"><rect width="650" height="400" fill="#f0e8c8"/><path d="M31 333h588" stroke="#444732" stroke-width="5"/><path d="M56 130h162v201H56zm188 0h162v201H244zm188 0h162v201H432z" fill="#fbf1d4" stroke="#4f4c2e" stroke-width="4"/><path d="m37 139 34-62h133l32 62zm188 0 33-62h134l33 62zm188 0 33-62h132l34 62z" fill="#a85739" stroke="#503e2c" stroke-width="4"/><path d="M100 78l-18 60m70-60v60m31-60 19 60m85-60-16 60m56-60v60m31-60 17 60m82-60-15 60m64-60v60m31-60 20 60" stroke="#f6e8c8" stroke-width="15"/><path d="M75 250h124m64 0h123m64 0h124" stroke="#4f4c2e" stroke-width="9"/><g fill="#6c7d3f"><circle cx="94" cy="219" r="18"/><circle cx="126" cy="212" r="22"/><circle cx="162" cy="225" r="14"/><path d="M295 239q-31-17-11-50h37q21 33-10 50zm225 0q-25-20-9-51h46q21 31-7 51z"/></g></svg>`;

function factList(rows) {
  const facts=rows.filter(([,value])=>typeof value==="string"&&value);
  return facts.length?`<dl class="facts">${facts.map(([label,value])=>`<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>`:"";
}

const routes=configuredRoutes;
async function home({cms,settings},cards) {
  const [intro,vendors,listings]=await Promise.all([cms.entry("page","market-home"),cms.list("vendor",{count:8}),cms.list("product_listing",{count:8})]);
  return `<section class="width hero"><header><h1>${h(intro?.title||settings.site_title)}</h1><p>${h(intro?.excerpt||settings.site_description)}</p>
    <div class="actions">${link("/vendors","Find vendors")}${link("/listings","Browse goods","text-link")}</div></header>${(intro&&cover(intro,'fetchpriority="high"'))||art}</section>
    <section class="width band"><h2>Vendors at the market</h2>${cards(vendors.items)}</section><section class="width band"><h2>On the stalls</h2>${cards(listings.items)}</section>`;
}
async function details(entry,{cms,settings},cards) {
  const data=metadata(entry.meta_json);
  if (entry.content_type_key==="product_listing") {
    const vendor=typeof data.vendor_slug==="string"&&slugPattern.test(data.vendor_slug)?await cms.entry("vendor",data.vendor_slug):null;
    const contact=vendor&&metadata(vendor.meta_json).inquiry_url;
    return `${vendor?`<p>Vendor ${link(entryPath(vendor),vendor.title,"text-link")}</p>`:""}
      ${link(publicLink(contact)||settings.inquiry_url,"Ask about this listing")}`;
  }
  if (entry.content_type_key!=="vendor") return "";
  const related=(await cms.recent("product_listing")).items.filter((row)=>metadata(row.meta_json).vendor_slug===entry.slug);
  return `${factList([["Location",data.location],["Opening hours",data.hours]])}
    ${link(publicLink(data.inquiry_url)||settings.inquiry_url,"Contact this vendor")}
    <section class="band"><h2>Listings from this vendor</h2>${cards(related)}</section>`;
}

export const theme=makeTheme(manifest,{routes,home,details});
