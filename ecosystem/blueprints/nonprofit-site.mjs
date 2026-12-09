import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSiteGateway } from "./site-gateway.mjs";

const slug = /^[a-z][a-z0-9_-]{1,63}$/u;
const receipt = /^\/v1\/contributions\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const donor = /^Bearer [a-f0-9]{64}$/u;
const json = "application/json; charset=utf-8";
const html = "text/html; charset=utf-8";
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function origin(value) {
  const url = new URL(value);
  if (url.origin !== value || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) throw new Error("Configure trusted site origins.");
  return value;
}

function send(response, status, body, type = json) {
  response.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }).end(body);
}

async function bounded(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > 16_384) throw new Error("Response exceeds the site limit");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function privacyPage(policy) {
  if (!Number.isSafeInteger(policy?.version) || policy.version < 0 || !Array.isArray(policy.purposes) || policy.purposes.length > 20) {
    throw new Error("Invalid privacy policy");
  }
  const purposes = policy.purposes.map(item => "<li><h2>" + escape(item.label) + "</h2><p>" +
    escape(item.description) + "</p></li>").join("");
  const body = policy.version ? "<p>Policy version " + policy.version + ".</p><ul>" + purposes + "</ul>" :
    "<p>No privacy policy has been published for this site.</p>";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>Privacy policy</title></head><body><main><h1>Privacy policy</h1>' + body + '<p><a href="/">Home</a></p></main></body></html>';
}

export function createNonprofitSite({ siteOrigin, theme, donations, events, newsletter, privacy, campaigns, eventSlugs = [] }) {
  const site = origin(siteOrigin);
  const giving = origin(donations);
  const schedule = origin(events);
  const mail = origin(newsletter);
  const policy = origin(privacy);
  if (!Array.isArray(campaigns) || !campaigns.length || campaigns.length > 4 || !campaigns.every(value => typeof value === "string" && slug.test(value)) ||
      !Array.isArray(eventSlugs) || eventSlugs.length > 4 || !eventSlugs.every(value => typeof value === "string" && slug.test(value))) {
    throw new Error("Configure up to four campaign and event slugs.");
  }
  const read = (path, service) => ({ path, targetPath: path, service, methods: ["GET", "HEAD"] });
  const routes = [
    ...["/campaigns", "/receipt", "/checkout/return", "/assets/donations.mjs", "/assets/donations.css", "/v1/campaigns"]
      .map(path => read(path, giving)),
    ...campaigns.flatMap(key => [
      read("/campaigns/" + key, giving), read("/v1/campaigns/" + key, giving),
      { path: "/v1/campaigns/" + key + "/contribute", targetPath: "/v1/campaigns/" + key + "/contribute", service: giving, methods: ["POST"] },
    ]),
    read("/events", schedule),
    ...eventSlugs.map(key => read("/events/" + key, schedule)),
    { path: "/newsletter/subscribe", targetPath: "/subscribe", service: mail, methods: ["GET", "POST"] },
    ...["/confirm", "/unsubscribe"].map(path => ({ path, targetPath: path, service: mail, methods: ["GET", "POST"] })),
    read("/v1/policy", policy),
  ];
  const fallback = createSiteGateway({ siteOrigin: site, theme, routes }).listeners("request")[0];

  const server = createServer({ requestTimeout: 8_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    const path = request.url ?? "";
    if (request.method !== "GET" || (path !== "/privacy" && !receipt.test(path))) return fallback(request, response);
    try {
      if (path === "/privacy") {
        const result = await fetch(policy + "/v1/policy", {
          redirect: "error", credentials: "omit", signal: AbortSignal.timeout(5000),
        });
        if (!result.ok) {
          await result.body?.cancel();
          return send(response, result.status === 404 ? 404 : 503, JSON.stringify({ error: "Privacy policy unavailable" }));
        }
        return send(response, 200, privacyPage(JSON.parse(await bounded(result))), html);
      }
      const authorization = request.headers.authorization ?? "";
      if (!donor.test(authorization) || request.headers.origin && request.headers.origin !== site) {
        return send(response, 404, JSON.stringify({ error: "Contribution not found" }));
      }
      const result = await fetch(giving + path, { redirect: "error", credentials: "omit", cache: "no-store",
        signal: AbortSignal.timeout(5000), headers: { Authorization: authorization, Accept: "application/json" } });
      if (result.status !== 200) {
        await result.body?.cancel();
        return send(response, [401, 403, 404].includes(result.status) ? 404 : 503,
          JSON.stringify({ error: "Contribution unavailable" }));
      }
      return send(response, 200, await bounded(result));
    } catch {
      if (!response.destroyed) return send(response, 503, JSON.stringify({ error: "Site service unavailable" }));
    }
  });
  server.maxConnections = 64;
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(config.port ?? 4385);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid nonprofit site port");
  const server = createNonprofitSite(config);
  server.listen(port, "127.0.0.1", () => console.log("Nonprofit site listening on loopback port " + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
