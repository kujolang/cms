import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { delivery, origin, responseText } from "./cms.mjs";
import { pageBlocks } from "./presentation.mjs";
import { metadata } from "./cms.mjs";
import { h } from "./html.mjs";
import { managedMedia } from "./media.mjs";

const mime = {
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", webp: "image/webp",
  woff2: "font/woff2", jpg: "image/jpeg", png: "image/png", avif: "image/avif",
};
const discovery = new Map([
  ["/.well-known/kujo-webmcp.json", "application/json"], ["/.well-known/kujo-site-index.json", "application/json"],
  ["/assets/js/kujo-webmcp.js", mime.js], ["/v1/webmcp", "application/json"],
  ["/v1/webmcp/site", "application/json"], ["/v1/webmcp/tools", "application/json"],
  ["/v1/webmcp/search", "application/json"], ["/v1/webmcp/content", "application/json"], ["/v1/webmcp/record", "application/json"],
]);

function response(request, reply, status, body, type = "text/html; charset=utf-8", headers = {}) {
  reply.writeHead(status, {
    "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' https:; media-src 'self' https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ...headers,
  });
  reply.end(request.method === "HEAD" ? undefined : body);
}

export function createThemeServer({ root, theme, cmsOrigin, siteOrigin, webmcp = true, onError = console.error }) {
  cmsOrigin = origin(cmsOrigin);
  siteOrigin = origin(siteOrigin);
  const { manifest, layout } = theme;
  const feedType = manifest.content_types.includes("article") ? "article" : manifest.content_types[0];
  const assets = new Map(Object.values(manifest.assets).flat().map((path) => [
    `/assets/${path.replace(/^public\//u, "")}`, new URL(path, root),
  ]));
  assets.set("/assets/kujo-blocks.css", new URL("./blocks.css", import.meta.url));
  const siteMaps = new Map(manifest.content_types.map((type) => [
    `/sitemaps/content-type/${type}`, `/sitemaps/content-type/${type}`,
  ]));
  const server = createServer({
    headersTimeout: 8_000, requestTimeout: 10_000, maxHeaderSize: 8_192, connectionsCheckingInterval: 1_000,
  }, async (request, reply) => {
    if (!["GET", "HEAD"].includes(request.method)) {
      return response(request, reply, 405, "Method not allowed", "text/plain", { Allow: "GET, HEAD" });
    }
    if (!/^\/(?!\/)/u.test(request.url || "") || request.url.length > 4096 || /[\\\u0000-\u0020\u007f]/u.test(request.url)) {
      return response(request, reply, 400, "Invalid request", "text/plain");
    }
    const { pathname, searchParams } = new URL(request.url, siteOrigin);
    const context = {
      pathname, searchParams, webmcp, siteOrigin, cms: delivery(cmsOrigin, AbortSignal.timeout(8_000)),
      settings: manifest.defaults, menus: { header: [], footer: [] },
    };

    if (pathname.startsWith("/media/")) {
      try {
        const result = await managedMedia(context.cms, pathname);
        if (result.bytes) {
          return response(request, reply, 200, result.bytes, result.contentType, { "Cache-Control": "public, max-age=300" });
        }
        return response(request, reply, result.status, "Media unavailable", "text/plain");
      } catch (error) {
        onError(error);
        return response(request, reply, 502, "Media unavailable", "text/plain");
      }
    }
    try {
      if (assets.has(pathname)) {
        const type = mime[pathname.split(".").at(-1)];
        return response(request, reply, 200, await readFile(assets.get(pathname)), type, { "Cache-Control": "public, max-age=300" });
      }
      if (pathname === "/robots.txt") {
        return response(request, reply, 200, `User-agent: *\nSitemap: ${siteOrigin}/sitemap.xml\n`, "text/plain; charset=utf-8");
      }
      if (pathname === "/sitemap.xml") {
        const links = [...siteMaps.keys()].map((path) => `<sitemap><loc>${h(siteOrigin + path)}</loc></sitemap>`).join("");
        return response(request, reply, 200, `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${links}</sitemapindex>`, "application/xml");
      }
      const type = pathname === "/rss.xml" ? "application/rss+xml"
        : siteMaps.has(pathname) ? "application/xml"
        : webmcp && discovery.get(pathname);
      if (type) {
        const upstream = await context.cms.fetchPublic(pathname === "/rss.xml" ? `/rss/content-type/${feedType}` : pathname,
          webmcp && discovery.has(pathname) ? searchParams : {});
        if (upstream.status >= 500) {
          await upstream.body?.cancel();
          throw new Error("CMS discovery is temporarily unavailable");
        }
        if (!upstream.ok && type === mime.js) {
          await upstream.body?.cancel();
          return response(request, reply, upstream.status, "", "text/plain");
        }
        return response(request, reply, upstream.status, await responseText(upstream), type);
      }

      [context.settings, context.menus] = await Promise.all([context.cms.settingData(manifest), context.cms.navigation()]);
      // Reuse the entry the theme actually approved for this public detail route.
      let document, pageTitle;
      const readEntry = context.cms.entry;
      context.cms.entry = async (...args) => {
        const row = await readEntry(...args);
        if (row?.content_type_key === "page" && pathname === "/page/" + row.slug) {
          pageTitle = row.title;
          document = pageBlocks(metadata(row.meta_json));
        }
        return row;
      };
      const page = await theme.page(context);
      if (page && document && (!page.status || page.status === 200)) {
        page.body = '<article class="kujo-page-content"><h1>' + h(pageTitle) + '</h1>' + document + '</article>';
        page.blocks = true;
      }
      if (page) return response(request, reply, page.status || 200, layout(context, page));
      const missing = theme.missing(context);
      return response(request, reply, 404, layout(context, { ...missing, robots: "noindex,follow" }));
    } catch (error) {
      onError(error);
      if (reply.headersSent) return reply.end();
      const unavailable = theme.unavailable(context);
      response(request, reply, 503, layout(context, { ...unavailable, robots: "noindex,follow" }), undefined, { "Retry-After": "30" });
    }
  });
  server.maxConnections = 128;
  return server;
}

export function listen({ theme, root, port }) {
  port = Number(process.env.THEME_PORT || port);
  const host = process.env.THEME_HOST || "127.0.0.1";
  const server = createThemeServer({
    root, theme, cmsOrigin: process.env.CMS_BASE_URL || "http://127.0.0.1:4200",
    siteOrigin: process.env.THEME_SITE_URL || `http://127.0.0.1:${port}`,
    webmcp: process.env.THEME_WEBMCP !== "false",
    onError: (error) => console.error(`${theme.manifest.name}: ${error.message}`),
  });
  server.listen(port, host, () => console.log(`${theme.manifest.name} serving http://${host}:${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
  return server;
}
