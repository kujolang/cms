import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { cmsClient, manifest, publicUrl, readBounded, slugPattern } from "./app/cms.mjs";
import { archive, detail, escape, failure, home } from "./app/templates.mjs";

const cacheSeconds = 300;
const files = new Map([
  ["/assets/kujo-blocks.css", ["public/blocks.css", "text/css; charset=utf-8"]],
  ["/assets/journal.css", ["public/journal.css", "text/css; charset=utf-8"]],
  ["/assets/low-tide.webp", ["public/low-tide.webp", "image/webp"]],
]);
const discovery = new Map([
  ["/rss.xml", ["/rss/content-type/article", "application/rss+xml"]],
  ["/sitemaps/content-type/article", ["/sitemaps/content-type/article", "application/xml"]],
  ["/sitemaps/content-type/page", ["/sitemaps/content-type/page", "application/xml"]],
]);
const webmcpPaths = new Map([
  ["/.well-known/kujo-webmcp.json", "application/json"],
  ["/.well-known/kujo-site-index.json", "application/json"],
  ["/assets/js/kujo-webmcp.js", "text/javascript"],
  ["/v1/webmcp", "application/json"],
  ["/v1/webmcp/tools", "application/json"],
  ["/v1/webmcp/site", "application/json"],
  ["/v1/webmcp/search", "application/json"],
  ["/v1/webmcp/content", "application/json"],
  ["/v1/webmcp/record", "application/json"],
]);
const contentTypes = ["article", "page"];
const html = "text/html; charset=utf-8";

function pageNumber(query) {
  const value = query.get("page");
  return value && /^[1-9]\d{0,3}$/.test(value) ? Number(value) : 1;
}

function write(req, res, status, type, body, headers = {}) {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; img-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    ...headers,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

async function render(cms, context, query) {
  const { pathname, settings } = context;
  const [, section, slug] = pathname.split("/");
  const page = pageNumber(query);
  const limit = settings.articles_per_page;
  const offset = (page - 1) * limit;

  if (pathname === "/") {
    const { items } = await cms.articles({ limit });
    return [200, home(context, items)];
  }
  if (pathname === "/archive") {
    const q = (query.get("q") || "").trim().slice(0, 200);
    const options = { limit, offset };
    const match = q.toLocaleLowerCase("en-US");
    const result = q ? cms.matchingArticles((entry) =>
      `${entry.title} ${entry.excerpt || ""}`.toLocaleLowerCase("en-US").includes(match), options)
      : cms.articles(options);
    const [{ items, total, more, truncated }, groups] = await Promise.all([result, cms.taxonomyGroups()]);
    return [200, archive(context, items, { q, page, more: more ?? offset + limit < total, truncated, groups })];
  }
  if (!slug || !slugPattern.test(slug) || pathname !== `/${section}/${slug}`) {
    return [404, failure(context, 404)];
  }
  if (contentTypes.includes(section)) {
    const entry = await cms.entry(section, slug);
    if (!entry) return [404, failure(context, 404)];
    const groups = section === "article" ? await cms.taxonomyGroups() : [];
    return [200, detail(context, entry, groups)];
  }
  if (section === "author") {
    const [{ items, total }, profile] = await Promise.all([
      cms.articles({ limit, offset, author: slug }), cms.entry("page", `author-${slug}`),
    ]);
    if (!total && !profile) return [404, failure(context, 404)];
    const title = profile?.title || slug;
    return [200, archive(context, items, { title, intro: profile?.body, page, more: offset + limit < total })];
  }
  if (section === "category" || section === "tag") {
    const groups = await cms.taxonomyGroups();
    const term = groups.find((group) => group.key === section)?.terms.find((candidate) => candidate.slug === slug);
    if (!term) return [404, failure(context, 404)];
    const { items, more, truncated } = await cms.matchingArticles((entry) =>
      entry.terms?.some((item) => Number(item.id) === Number(term.id)), { limit, offset });
    return [200, archive(context, items, { title: term.name, page, more, truncated })];
  }
  return [404, failure(context, 404)];
}

export function createJournal({
  cmsOrigin = publicUrl(process.env.CMS_BASE_URL, "http://127.0.0.1:4200"),
  siteOrigin = publicUrl(process.env.JOURNAL_SITE_URL, "http://127.0.0.1:4310"),
  webmcp = process.env.JOURNAL_WEBMCP !== "false",
  onError = (error) => console.error("Journal:", error.message),
} = {}) {
  const cms = cmsClient(cmsOrigin);
  const blankMenus = { header: [], footer: [] };
  const server = createServer(async (req, res) => {
    if (!["GET", "HEAD"].includes(req.method)) return write(req, res, 405, "text/plain", "Method not allowed", { Allow: "GET, HEAD" });
    if (!req.url?.startsWith("/") || req.url.startsWith("//") || /[\\\u0000-\u0020\u007f]/u.test(req.url) || req.url.length > 4096) {
      return write(req, res, 400, "text/plain", "Invalid request");
    }
    const { pathname, searchParams } = new URL(req.url, siteOrigin);
    const context = { settings: manifest.defaults, menus: blankMenus, pathname, siteOrigin, webmcp };
    try {
      if (files.has(pathname)) {
        const [path, type] = files.get(pathname);
        return write(req, res, 200, type, await readFile(new URL(path, import.meta.url)), {
          "Cache-Control": `public, max-age=${cacheSeconds}`,
        });
      }
      if (pathname === "/robots.txt") {
        return write(req, res, 200, "text/plain; charset=utf-8", `User-agent: *\nSitemap: ${siteOrigin}/sitemap.xml\n`);
      }
      if (pathname === "/sitemap.xml") {
        const locations = contentTypes.map((type) => `<sitemap><loc>${escape(siteOrigin)}/sitemaps/content-type/${type}</loc></sitemap>`);
        return write(req, res, 200, "application/xml", `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locations.join("")}</sitemapindex>`);
      }
      const proxy = discovery.get(pathname) || (webmcp && webmcpPaths.has(pathname) && [pathname, webmcpPaths.get(pathname)]);
      if (proxy) {
        const [path, type] = proxy;
        const upstream = await cms.request(path, webmcpPaths.has(pathname) ? searchParams : undefined);
        if (upstream.status >= 500) {
          await upstream.body?.cancel();
          throw new Error(`CMS discovery returned HTTP ${upstream.status}`);
        }
        if (!upstream.ok && type === "text/javascript") {
          await upstream.body?.cancel();
          return write(req, res, upstream.status, "text/plain", "");
        }
        return write(req, res, upstream.status, type,
          req.method === "HEAD" ? (await upstream.body?.cancel(), "") : await readBounded(upstream, 4 * 1024 * 1024));
      }

      [context.settings, context.menus] = await Promise.all([cms.settings(), cms.menus()]);
      const [status, body] = await render(cms, context, searchParams);
      write(req, res, status, html, body);
    } catch (error) {
      onError(error);
      write(req, res, 503, html, failure(context, 503), { "Retry-After": "30" });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 8_000;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.JOURNAL_HOST || "127.0.0.1";
  const port = Number(process.env.JOURNAL_PORT || 4310);
  const server = createJournal();
  server.listen(port, host, () => console.log(`Journal listening at http://${host}:${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
