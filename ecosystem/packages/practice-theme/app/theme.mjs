import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {professionalTheme} from "./directory.mjs";
const {h,paragraphs,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const config={
  introSlug:"practice-home",actionKey:"appointment_url",navAction:"Appointments",mainAction:"Request an appointment",hideFromPrimary:[],
  collections:[
    {path:"/services",title:"Services",type:"service",format:"services"},
    {path:"/providers",title:"Providers",type:"provider",format:"people",noteField:"specialty",sectionClass:"directory-band"},
    {path:"/locations",title:"Locations",type:"location",format:"locations",noteField:"address"},
    {path:"/patient-resources",title:"Patient resources",type:"patient_resource",format:"resources"}
  ],
  home({intro,settings,action,render}){
    return `<section class="hero"><div class="width hero-inner"><div><h1>${h(intro?.title||settings.site_title)}</h1>
      <p>${h(intro?.excerpt||settings.site_description)}</p>${action(settings.appointment_url,"Request an appointment")}</div>
      <aside class="quick-links"><h2>Plan your visit</h2><ul><li><a href="/providers">Find a provider →</a></li>
      <li><a href="/locations">Office information →</a></li><li><a href="/patient-resources">Patient resources →</a></li></ul></aside></div></section>
      <div class="split">${render("/services")}${render("/locations")}</div>${render("/providers")}${render("/patient-resources")}`;
  },
  async details({context,entry,data,anchor,action}){
    if(entry.content_type_key==="provider"){
      const location=slugPattern.test(data.location_slug||"")?await context.cms.entry("location",data.location_slug):null;
      return `<div class="profile-note">${data.specialty?`<p>${h(data.specialty)}</p>`:""}${location?`<p>Office: ${anchor(location)}</p>`:""}</div>`;
    }
    if(entry.content_type_key!=="location")return "";
    const phone=typeof data.office_phone==="string"&&/^\+?[\d ().-]{7,25}$/u.test(data.office_phone)?data.office_phone.replace(/[^0-9+]/g,""):"";
    return `<section class="office"><h2>Office information</h2>${paragraphs(data.address)}${paragraphs(data.hours)}
      ${phone?`<a href="tel:${h(phone)}">${h(data.office_phone)}</a>`:""}${action(data.directions_url,"Directions","nav-action")}</section>`;
  }
};
export const theme=professionalTheme(manifest,config);
