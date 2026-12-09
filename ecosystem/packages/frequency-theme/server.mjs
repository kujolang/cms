import { readFile } from "node:fs/promises";
import { kit } from "./kit.mjs";
import { theme } from "./app/theme.mjs";

const port=Number(process.env.THEME_PORT || 4333);
const host=process.env.THEME_HOST || "127.0.0.1";
const cmsOrigin=kit.origin(process.env.CMS_BASE_URL || "http://127.0.0.1:4200");
const siteOrigin=kit.origin(process.env.THEME_SITE_URL || `http://127.0.0.1:${port}`);
const preview=await readFile(new URL("./public/room-tone.mp3",import.meta.url));
const server=kit.createThemeServer({
  root:new URL("./",import.meta.url),theme,cmsOrigin,siteOrigin,
  webmcp:process.env.THEME_WEBMCP!=="false",onError:(error)=>console.error(`Frequency: ${error.message}`),
});
const [themeHandler]=server.listeners("request");
server.off("request",themeHandler);

async function podcastFeed() {
  const cms=kit.delivery(cmsOrigin);
  const [pages,settings]=await Promise.all([cms.list("episode",{count:60}),cms.settingData(theme.manifest)]);
  const items=pages.items.map((entry)=>{
    const meta=kit.metadata(entry.meta_json);
    const audio=kit.publicLink(meta.audio_url);
    if(!audio || !Number.isInteger(meta.audio_bytes) || meta.audio_bytes<1 || meta.audio_bytes>200_000_000) return "";
    const itemUrl=siteOrigin+kit.entryPath(entry);
    const audioUrl=new URL(audio,siteOrigin).href;
    const date=kit.date(entry.published_at);
    return `<item><title>${kit.h(entry.title)}</title><link>${kit.h(itemUrl)}</link><guid isPermaLink="true">${kit.h(itemUrl)}</guid>
      <description>${kit.h(entry.excerpt)}</description>${date?`<pubDate>${date.toUTCString()}</pubDate>`:""}
      <enclosure url="${kit.h(audioUrl)}" length="${meta.audio_bytes}" type="audio/mpeg"/></item>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${kit.h(settings.site_title)}</title>
    <link>${kit.h(siteOrigin)}</link><description>${kit.h(settings.site_description)}</description>${items}</channel></rss>`;
}
server.on("request",async(request,response)=>{
  const path=request.url?.split("?")[0];
  if(path!=="/audio/room-tone.mp3" && path!=="/podcast.xml") return themeHandler(request,response);
  if(!["GET","HEAD"].includes(request.method)){
    response.writeHead(405,{Allow:"GET, HEAD","Cache-Control":"no-store"}).end();
    return;
  }
  try {
    const body=path==="/podcast.xml" ? await podcastFeed():preview;
    response.writeHead(200,{
      "Content-Type":path==="/podcast.xml"?"application/rss+xml; charset=utf-8":"audio/mpeg",
      "Content-Length":Buffer.byteLength(body),"X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
      "Cache-Control":"public, max-age=300",
    }).end(request.method==="HEAD"?undefined:body);
  } catch {
    response.writeHead(503,{"Cache-Control":"no-store","Retry-After":"30","Content-Type":"text/plain; charset=utf-8"}).end(request.method==="HEAD"?undefined:"Podcast feed unavailable");
  }
});
server.listen(port,host,()=>console.log(`Frequency serving http://${host}:${port}`));
for(const signal of ["SIGTERM","SIGINT"]) process.once(signal,()=>server.close());
