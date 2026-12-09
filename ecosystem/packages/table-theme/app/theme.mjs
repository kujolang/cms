import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {professionalTheme} from "./directory.mjs";
const {date,h,metadata,paragraphs,publicLink}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const dateFormat=new Intl.DateTimeFormat("en-US",{month:"long",day:"numeric",year:"numeric",timeZone:"UTC"});
function menuGroups(items,{settings,anchor}){
  const groups=Map.groupBy(items,(entry)=>String(metadata(entry.meta_json).course||"Menu").slice(0,100));
  return `<div class="printed-menu">${[...groups].map(([course,entries])=>`<section><h3>${h(course)}</h3>
    <ol>${entries.map((entry)=>{
      const cents=metadata(entry.meta_json).price_cents;
      const currency=["USD","CAD","EUR","GBP"].includes(settings.currency)?settings.currency:"USD";
      const price=Number.isInteger(cents)&&cents>=0&&cents<10_000_000
        ?new Intl.NumberFormat("en-US",{style:"currency",currency}).format(cents/100):"";
      return `<li><div><h4>${anchor(entry)}</h4><p>${h(entry.excerpt)}</p></div>${price?`<strong>${h(price)}</strong>`:""}</li>`;
    }).join("")}</ol></section>`).join("")}</div>`;
}
const config={
  introSlug:"table-home",actionKey:"reservation_url",navAction:"Reservations",mainAction:"Reserve a table",hideFromPrimary:[],
  collections:[
    {path:"/menu",title:"Menu",type:"menu_item",format:"menu",render:menuGroups},
    {path:"/visit",title:"Hours and location",type:"location",format:"locations",noteField:"address"},
    {path:"/events",title:"Events",type:"event",format:"events"}
  ],
  home({intro,settings,cover,action,render}){
    return `<section class="hero"><div class="width hero-inner"><h1>${h(intro?.title||settings.site_title)}</h1>
      <p>${h(intro?.excerpt||settings.site_description)}</p><div class="actions">${action(settings.reservation_url,"Reserve a table")}
      <a href="/menu">Explore the menu</a></div>${intro?cover(intro,'fetchpriority="high"'):""}</div></section>
      ${render("/menu")}<div class="visit-panel">${render("/visit")}</div>${render("/events")}`;
  },
  entryAction(entry,data,settings){
    return entry.content_type_key==="event"?publicLink(data.reservation_url)||settings.reservation_url:settings.reservation_url;
  },
  async details({entry,data,action}){
    if(entry.content_type_key==="location")return `<section class="visit-info"><h2>Visit</h2>${paragraphs(data.address)}
      <h2>Opening hours</h2>${paragraphs(data.hours)}${action(data.directions_url,"Directions","nav-action")}</section>`;
    if(entry.content_type_key==="event"){
      const time=date(data.event_start);
      return time?`<p class="entry-note">Scheduled for ${dateFormat.format(time)}</p>`:"";
    }
    const notes=typeof data.dietary_notes==="string"?data.dietary_notes:"";
    return notes?`<p class="entry-note">${h(notes)}</p>`:"";
  }
};
export const theme=professionalTheme(manifest,config);
