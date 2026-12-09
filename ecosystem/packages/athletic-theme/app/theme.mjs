import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {professionalTheme} from "./directory.mjs";
const {date,h,metadata,paragraphs,publicLink,slugPattern}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const dateFormat=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"UTC"});
const when=(entry)=>date(metadata(entry.meta_json).session_start);
const timeOrder=(items)=>[...items].sort((a,b)=>(when(a)?.getTime()??Infinity)-(when(b)?.getTime()??Infinity));
function schedule(items,{anchor,action}){
  return `<ol class="schedule">${timeOrder(items).map((entry)=>{
    const data=metadata(entry.meta_json);
    const time=when(entry);
    return `<li>${time?`<time datetime="${time.toISOString()}">${dateFormat.format(time)} UTC</time>`:'<span>Time to be confirmed</span>'}
      <div><h3>${anchor(entry)}</h3><p>${h(entry.excerpt)}</p></div>${action(data.booking_url,"Book","nav-action")}</li>`;
  }).join("")}</ol>`;
}
const config={
  introSlug:"athletic-home",actionKey:"booking_url",navAction:"Book a session",mainAction:"Book a session",hideFromPrimary:[],
  collections:[
    {path:"/classes",title:"Class schedule",type:"class_session",format:"schedule",render:schedule,order:timeOrder},
    {path:"/programs",title:"Training programs",type:"program",format:"programs"},
    {path:"/trainers",title:"Trainers",type:"trainer",format:"people",noteField:"focus"},
    {path:"/memberships",title:"Memberships",type:"membership_tier",format:"memberships",noteField:"price_label"}
  ],
  home({intro,settings,cover,action,render}){
    return `<section class="hero"><div class="width hero-inner"><h1>${h(intro?.title||settings.site_title)}</h1>
      <div><p>${h(intro?.excerpt||settings.site_description)}</p>${action("/classes","Find a class")}
      ${action(settings.memberships_url,"Join","nav-action")}</div>${intro?cover(intro,'fetchpriority="high"'):""}</div></section>
      ${render("/classes")}<div class="training">${render("/programs")}</div><div class="split">${render("/trainers")}${render("/memberships")}</div>`;
  },
  entryAction(entry,data,settings){
    return entry.content_type_key==="class_session"?publicLink(data.booking_url)||settings.booking_url:"";
  },
  async details({context,entry,data,anchor,action}){
    if(entry.content_type_key==="membership_tier")return `<div class="membership-note">${paragraphs(data.price_label)}${action(data.join_url||context.settings.memberships_url,"View membership details")}</div>`;
    if(entry.content_type_key!=="class_session")return "";
    const time=when(entry);
    const trainer=slugPattern.test(data.trainer_slug||"")?await context.cms.entry("trainer",data.trainer_slug):null;
    return `<section class="class-note"><h2>Session details</h2>${time?`<p>${dateFormat.format(time)} UTC</p>`:""}
      ${trainer?`<p>Trainer: ${anchor(trainer)}</p>`:""}${paragraphs(data.studio)}</section>`;
  }
};
export const theme=professionalTheme(manifest,config);
