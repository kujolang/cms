import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createPopupServer } from "../src/server.mjs";

const base = {
  id: "manual", campaign: "season-preview", title: "Featured <b>preview</b>",
  description: "A first-party demo for keyboard navigation.",
  routes: [{ path: "/shop", match: "prefix" }],
  trigger: { type: "button" }, cap: { mode: "document" }, requires_consent: false,
  starts_at: "2020-01-01T00:00:00Z", ends_at: "2099-01-01T00:00:00Z",
};
const config = [base, {
  ...base, id: "consented", title: "Offer for consenting visitors",
  routes: [{ path: "/offers", match: "exact" }],
  requires_consent: true, cap: { mode: "rolling", limit: 1, hours: 24 },
}, {
  ...base, id: "delayed", title: "Delayed preview",
  routes: [{ path: "/events", match: "exact" }], trigger: { type: "delay", milliseconds: 1500 },
}];
const starts = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/u, "Z");
config.push({ ...base, id: "upcoming", title: "Scheduled preview", starts_at: starts,
  routes: [{ path: "/upcoming", match: "exact" }], trigger: { type: "delay", milliseconds: 1500 } });
const cmsOrigin = process.env.POPUP_CMS_ORIGIN;
const fixtureCatalog = () => Response.json({ ok: true, data: { plugins: [{ status: "active", manifest: { key: "popup-builder" } }] } });
const service = await createPopupServer({ cmsOrigin: cmsOrigin || "https://cms.example", config, fetcher: cmsOrigin ? fetch : fixtureCatalog });
service.listen(0, "127.0.0.1");
await once(service, "listening");
const client = await readFile(new URL("browser-fixture-client.mjs", import.meta.url));
const site = createServer(async (request, response) => {
  if (request.url.startsWith("/popup/")) {
    const upstream = await fetch("http://127.0.0.1:" + service.address().port + request.url);
    response.writeHead(upstream.status, Object.fromEntries(upstream.headers));
    response.end(Buffer.from(await upstream.arrayBuffer()));
    return;
  }
  if (request.url === "/fixture.mjs") {
    response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    response.end(client);
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/popup/style.css"><title>Browser fixture</title></head><body><button type="button" data-promotion-open="manual">Open preview</button><button type="button" data-promotion-open="consented">Open offer</button><script type="module" src="/fixture.mjs"></script></body></html>');
});
site.listen(0, "127.0.0.1");
await once(site, "listening");
console.log("http://127.0.0.1:" + site.address().port);
console.log(starts);
process.on("SIGTERM", () => {
  site.close();
  service.close();
});
