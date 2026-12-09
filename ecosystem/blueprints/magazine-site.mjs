import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSiteGateway } from "./site-gateway.mjs";

const article = /^\/article\/[a-z0-9][a-z0-9_-]{0,127}$/u;
const html = value => String(value ?? "").replace(/[&<>"']/gu, ch =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

async function readResults(response, site) {
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > 96 * 1024) throw new Error("Search response exceeds the magazine limit");
    chunks.push(Buffer.from(chunk));
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!Array.isArray(data?.results) || data.results.length > 20) throw new Error("Invalid magazine search results");
  return data.results.flatMap(result => {
    const url = new URL(result.url, site);
    if (url.origin !== site || url.username || url.password || url.search || url.hash || !article.test(url.pathname) ||
        typeof result.title !== "string" || typeof result.description !== "string") return [];
    return [{ path: url.pathname, title: result.title.slice(0, 200), description: result.description.slice(0, 500) }];
  });
}

export function createMagazineSite({ siteOrigin, theme, search, newsletter }) {
  const routes = [
    { path: "/newsletter/subscribe", targetPath: "/subscribe", service: newsletter, methods: ["GET", "POST"] },
    { path: "/confirm", targetPath: "/confirm", service: newsletter, methods: ["GET", "POST"] },
    { path: "/unsubscribe", targetPath: "/unsubscribe", service: newsletter, methods: ["GET", "POST"] },
    { path: "/v1/search", targetPath: "/v1/search", service: search, methods: ["GET"] },
  ];
  const fallback = createSiteGateway({ siteOrigin, theme, routes }).listeners("request")[0];
  const site = new URL(siteOrigin).origin;
  const searchOrigin = new URL(search).origin;
  const server = createServer({ requestTimeout: 7000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    if (request.method !== "GET" || !request.url?.startsWith("/archive?") || request.url.length > 2048) return fallback(request, response);
    const incoming = new URL(request.url, site);
    const query = incoming.searchParams.get("q")?.trim();
    if (!query || query.length > 200 || [...incoming.searchParams.keys()].some(key => key !== "q")) return fallback(request, response);
    try {
      const parameters = new URLSearchParams({ q: query, type: "article", limit: "20" });
      const upstream = await fetch(searchOrigin + "/v1/search?" + parameters, {
        signal: AbortSignal.timeout(5500), redirect: "manual", credentials: "omit",
      });
      const results = await readResults(upstream, site);
      if (!results) return fallback(request, response);
      const rows = results.map(result => `<article><h2><a href="${html(result.path)}">${html(result.title)}</a></h2><p>${html(result.description)}</p></article>`).join("");
      const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
        <title>Search the magazine</title><meta name="robots" content="noindex,follow"><link rel="stylesheet" href="/assets/theme.css">
        </head><body><a class="skip" href="#main">Skip to content</a><header class="width"><a href="/">Magazine home</a>
        <a href="/archive">Browse the archive</a></header><main id="main" tabindex="-1" class="width listing"><h1>Search the magazine</h1>
        <form role="search" action="/archive"><label for="q">Search articles</label>
        <input id="q" name="q" value="${html(query)}" maxlength="200"><button type="submit">Search</button></form>
        ${rows || '<p>No published articles matched that search.</p>'}</main></body></html>`;
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" }).end(page);
    } catch {
      if (!response.headersSent) return fallback(request, response);
      response.destroy();
    }
  });
  server.maxConnections = 64;
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(config.port ?? 4380);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid magazine site port");
  const server = createMagazineSite(config);
  server.listen(port, "127.0.0.1", () => console.log("Magazine site listening on loopback port " + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
