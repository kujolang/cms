import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {professionalTheme} from "./directory.mjs";
const {h,metadata,paragraphs}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const config={
  introSlug:"ledger-home",actionKey:"consultation_url",navAction:"Talk to an advisor",mainAction:"Request a consultation",hideFromPrimary:["/faq"],
  collections:[
    {path:"/services",title:"Services",type:"service",format:"services"},
    {path:"/advisors",title:"Advisors",type:"advisor",format:"people",noteField:"role"},
    {path:"/resources",title:"Resources",type:"article",format:"resources",sectionClass:"directory-band"},
    {path:"/faq",title:"Frequently asked questions",type:"faq",format:"faq"}
  ],
  home({intro,settings,action,render}){
    return `<section class="hero"><div class="width hero-inner"><div><h1>${h(intro?.title||settings.site_title)}</h1>
      <p>${h(intro?.excerpt||settings.site_description)}</p>${action(settings.consultation_url,"Talk to an advisor")}</div></div></section>
      <div class="width ledgers"><section><h2>For individuals</h2><p>Explore services for individual records and financial organization.</p><a href="/services">Browse services →</a></section>
      <section><h2>For businesses</h2><p>Find advisors and services for the reporting needs of a small organization.</p><a href="/advisors">Meet the advisors →</a></section></div>
      ${render("/services")}${render("/resources")}<div class="split">${render("/advisors")}${render("/faq")}</div>`;
  },
  async details({context,entry,data,anchor}){
    if(entry.content_type_key==="advisor")return `<div class="profile-note">${paragraphs(data.role)}${paragraphs(data.focus)}</div>`;
    if(entry.content_type_key!=="service")return "";
    const members=(await context.cms.recent("advisor")).items.filter((item)=>{
      const services=metadata(item.meta_json).services;
      return Array.isArray(services)&&services.includes(entry.slug);
    });
    return members.length?`<section class="profile-note"><h2>Advisors who offer this service</h2><ul>${members.map((member)=>`<li>${anchor(member)}</li>`).join("")}</ul></section>`:"";
  }
};
export const theme=professionalTheme(manifest,config);
