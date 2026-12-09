import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {professionalTheme} from "./directory.mjs";

const {h,metadata,paragraphs}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const office=`<figure class="office-art"><svg viewBox="0 0 580 440" role="img" aria-label="An arched window and long meeting table">
<rect width="580" height="440" fill="#e0d2b6"/><path fill="#aca68a" d="M22 355h536v62H22z"/><path fill="#2b3e38" d="M165 110a125 90 0 0 1 250 0v211H165z"/><path fill="#b3c1a9" d="M183 111a107 72 0 0 1 214 0v202H183z"/>
<path d="M290 44v276m-109-146h218" stroke="#2b3e38" stroke-width="9"/><path d="m73 304 434 8-74 43H131z" fill="#4e4637"/><path d="M131 360h15l-4 49h-15zm288 0h15l4 49h-15z" fill="#4e4637"/></svg></figure>`;
const config={
  introSlug:"counsel-home",actionKey:"consultation_url",navAction:"Consultation",mainAction:"Request a consultation",hideFromPrimary:[],
  collections:[
    {path:"/practice-areas",title:"Practice areas",type:"practice_area",format:"practice-areas"},
    {path:"/attorneys",title:"Attorneys",type:"attorney",format:"people",noteField:"role",sectionClass:"directory-band"},
    {path:"/resources",title:"Resources",type:"article",format:"resources"}
  ],
  home({intro,settings,cover,action,sections}){
    return `<section class="hero"><div class="width hero-inner"><div><h1>${h(intro?.title||settings.site_title)}</h1>
      <p>${h(intro?.excerpt||settings.site_description)}</p>${action(settings.consultation_url,"Request a consultation")}</div>
      ${(intro&&cover(intro,'fetchpriority="high"'))||office}</div></section>${sections}`;
  },
  async details({context,entry,data,anchor}){
    if(entry.content_type_key==="attorney"&&data.role)return `<p class="profile-note">${h(data.role)}</p>${paragraphs(data.office)}`;
    if(entry.content_type_key!=="practice_area")return "";
    const people=(await context.cms.recent("attorney")).items.filter((item)=>{
      const areas=metadata(item.meta_json).practice_areas;
      return Array.isArray(areas)&&areas.includes(entry.slug);
    });
    return people.length?`<section class="profile-note"><h2>Related attorneys</h2><ul>${people.map((person)=>`<li>${anchor(person)}</li>`).join("")}</ul></section>`:"";
  }
};
export const theme=professionalTheme(manifest,config);
