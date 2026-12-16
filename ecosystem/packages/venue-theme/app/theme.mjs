import {readFileSync} from "node:fs";
import {kit} from "../kit.mjs";
import {professionalTheme} from "./directory.mjs";
const {date,h,metadata,paragraphs,publicLink}=kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const dates=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZone:"UTC"});
const when=(entry)=>date(metadata(entry.meta_json).event_start);
const order=(items)=>[...items].sort((a,b)=>(when(a)?.getTime()??Infinity)-(when(b)?.getTime()??Infinity));
function scheduled(time,event){
  let label=dates.format(time)+" UTC";
  if(typeof event.time_zone==="string" && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(event.time_zone)){
    try {
      label=new Intl.DateTimeFormat("en-US",{...dates.resolvedOptions(),timeZone:event.time_zone,
        timeZoneName:"short"}).format(time)+" ("+event.time_zone+")";
    } catch { /* An unknown IANA name falls back to the unambiguous UTC instant. */ }
  }
  return `<time datetime="${time.toISOString()}">${h(label)}</time>`;
}
function availability(event){
  if(event.event_status==="cancelled" || event.event_status==="canceled")return "Cancelled";
  if(event.event_status==="sold_out" || event.sold_out===true)return "Sold out";
  return "";
}
function calendar(items,{anchor,action}){
  return `<ol class="schedule">${order(items).map((entry)=>{
    const event=metadata(entry.meta_json);
    const time=when(entry);
    return `<li>${time?scheduled(time,event):'<span>Date to be announced</span>'}
      <div><h3>${anchor(entry)}</h3><p>${h(entry.excerpt)}</p>${event.room?`<small>${h(event.room)}</small>`:""}</div>
      ${availability(event)||action(event.tickets_url,"Tickets","nav-action")}</li>`;
  }).join("")}</ol>`;
}
const config={
  introSlug:"venue-home",actionKey:"tickets_url",navAction:"Ticket office",mainAction:"Tickets",hideFromPrimary:["/speakers"],
  collections:[
    {path:"/calendar",title:"Event calendar",type:"event",format:"calendar",render:calendar,order},
    {path:"/performers",title:"Performers",type:"performer",format:"people",noteField:"discipline"},
    {path:"/speakers",title:"Speakers",type:"speaker",format:"people",noteField:"topic"}
  ],
  home({intro,settings,cover,action,render}){
    return `<section class="hero"><div class="width hero-inner"><div><h1>${h(intro?.title||settings.site_title)}</h1>
      <p>${h(intro?.excerpt||settings.site_description)}</p><div class="actions">${action("/calendar","See the calendar")}
      ${action("/page/venue-information","Venue information","nav-action")}</div></div>${intro?cover(intro,'fetchpriority="high"'):""}</div></section>
      ${render("/calendar")}<div class="split">${render("/performers")}${render("/speakers")}</div>`;
  },
  entryAction(entry,data,settings){
    return entry.content_type_key==="event"&&!availability(data)?publicLink(data.tickets_url)||settings.tickets_url:"";
  },
  async details({context,entry,data,anchor}){
    if(entry.content_type_key!=="event")return "";
    const time=when(entry);
    const line=Array.isArray(data.lineup)?data.lineup.slice(0,12):[];
    const lineup=await Promise.all(line.map((person)=>person&&["speaker","performer"].includes(person.kind)?context.cms.entry(person.kind,person.slug):null));
    return `<div class="event-information">${time?`<p>${scheduled(time,data)}</p>`:""}${paragraphs(availability(data))}${paragraphs(data.room)}${paragraphs(data.access_information)}
      ${lineup.some(Boolean)?`<h2>Lineup</h2><ul>${lineup.filter(Boolean).map((person)=>`<li>${anchor(person)}</li>`).join("")}</ul>`:""}</div>`;
  }
};
export const theme=professionalTheme(manifest,config);
