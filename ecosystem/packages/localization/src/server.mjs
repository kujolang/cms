import { constants } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { open } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { buildProjection, describe, editorialCandidates, editorialState, escapeXml, localesFrom, LocalizationError, navigation, sitemap } from "./locales.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const pathPattern = /^([a-z][a-z0-9-]{0,23})\/([a-z0-9][a-z0-9_-]{0,79})\/([a-z0-9][a-z0-9-]{0,159})$/u;
const groupPattern = /^([a-z0-9][a-z0-9_-]{0,79})\/([a-z0-9][a-z0-9_-]{0,79})$/u;
const maxEntries = 1000;
const summaryLifetime = 15_000;
const sessionPattern = /^Bearer ([A-Za-z0-9._~-]{18,1024})$/u;
const permits = (permissions, needed) => permissions.some((permission) =>
  typeof permission === "string" && (permission === "*" || permission === needed ||
    (permission.endsWith(".*") && needed.startsWith(permission.slice(0, -1)))));

function send(response, status, content, type = "application/json; charset=utf-8", extra = {}) {
  const body = type.startsWith("application/json") ? JSON.stringify(content) : content;
  response.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body),
    "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
  response.end(body);
}

function article(result, record, locale) {
  const esc = escapeXml;
  const links = result.translation.indexable ? result.alternates.map(({ hreflang, href }) =>
    '<link rel="alternate" hreflang="' + esc(hreflang) + '" href="' + esc(href) + '">').join("") : '<meta name="robots" content="noindex">';
  const switcher = result.switches.map((item) => '<li><a href="' + esc(item.path) + '" lang="' + esc(item.hreflang) + '"' +
    (item.locale === locale.prefix ? ' aria-current="page"' : '') + '>' + esc(item.label) + '</a></li>').join("");
  const paragraphs = String(record.body ?? "").trim().split(/\n\s*\n/u).map((item) => "<p>" + esc(item) + "</p>").join("");
  return '<!doctype html><html lang="' + esc(locale.tag) + '" dir="' + locale.dir + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(record.title) + '</title>' +
    '<link rel="canonical" href="' + esc(result.canonical) + '">' + links + '</head><body>' +
    '<nav><ul>' + switcher + '</ul></nav><main><article><h1>' + esc(record.title) + '</h1>' + paragraphs + '</article></main></body></html>';
}

export function createLocalizationServer({ cmsOrigin, siteOrigin, statusBearer, configuration, editorialOrigin }) {
  const base = origin(cmsOrigin);
  const site = origin(siteOrigin ?? cmsOrigin);
  const editorial = editorialOrigin ? origin(editorialOrigin) : null;
  const options = localesFrom(configuration);
  if (typeof statusBearer !== "string" || statusBearer.length < 32) throw new Error("Set a dedicated Localization status bearer.");
  const admin = digest("Bearer " + statusBearer);
  let running;
  let summary;
  let waiting = 0;

  async function cms(path, signal, session) {
    const headers = session ? { "x-cms-session": session } : {};
    const reply = await fetchJson(base + path, { signal, headers, maxBytes: 4 * 1024 * 1024, cache: "no-store" });
    if (session && [401, 403].includes(reply.status)) throw new LocalizationError(reply.status, "CMS denied the editorial request.");
    if (reply.status === 404) throw new LocalizationError(404, "CMS record was not found.");
    if (reply.status !== 200 || reply.data?.ok !== true) throw new LocalizationError(503, "CMS localization source is unavailable.");
    return reply.data.data;
  }

  async function enforceActive(signal) {
    const catalog = await cms("/v1/extensions/catalog", signal);
    if (!catalog.plugins?.some((plugin) => plugin.status === "active" && plugin.manifest?.key === "localization")) {
      summary = undefined;
      throw new LocalizationError(404, "Localization is inactive.");
    }
    return catalog;
  }

  async function entries(query, signal, session) {
    const rows = [];
    let cursor = null;
    do {
      const page = await cms("/v1/entries?limit=50&pagination=cursor&sort_by=id&sort_dir=desc" +
        "&fields=id,content_type_key,slug,title,status,meta_json,updated_at" + query + (cursor ? "&cursor=" + cursor : ""), signal, session);
      if (!Array.isArray(page?.items) || page.items.length > 50 || !Number.isSafeInteger(page.total) ||
          page.total < rows.length + page.items.length || page.total > maxEntries) {
        throw new LocalizationError(503, "Entry limit exceeded or the CMS page is invalid.");
      }
      let lastId = cursor ?? Infinity;
      for (const item of page.items) {
        if (!Number.isSafeInteger(item?.id) || item.id <= 0 || item.id >= lastId) {
          throw new LocalizationError(503, "CMS entries are out of order.");
        }
        lastId = item.id;
      }
      rows.push(...page.items);
      const next = page.next_cursor ?? page.pagination?.next_cursor ?? null;
      const nextCursor = next === null ? null : Number(next);
      if (nextCursor !== null && (page.items.length === 0 || nextCursor !== lastId || rows.length === page.total)) {
        throw new LocalizationError(503, "CMS cursor is invalid.");
      }
      cursor = nextCursor;
      if (cursor === null && rows.length < page.total) throw new LocalizationError(503, "CMS projection could not finish.");
    } while (cursor !== null);
    return rows;
  }

  async function project() {
    const signal = AbortSignal.timeout(8000);
    await enforceActive(signal);
    return buildProjection(await entries("&status=published", signal), options, site);
  }
  function projection() {
    running ??= project().then((current) => {
      summary = { expires: Date.now() + summaryLifetime,
        counts: { groups: current.groups.size, translations: current.routes.size, rejected: current.rejected } };
      return current;
    }, (error) => {
      summary = undefined;
      throw error;
    }).finally(() => { running = undefined; });
    return running;
  }

  function aggregate(response) {
    if (summary && Date.now() < summary.expires) return send(response, 200, summary.counts);
    // Older native CMS versions wait synchronously for the connector's Ability response.
    // Start the refresh asynchronously so CMS can answer our catalog and entry reads.
    setImmediate(() => void projection().catch(() => {}));
    return send(response, 503, { error: "Localization status is refreshing." }, undefined, { "retry-after": "2" });
  }

  function resultForRoute(current, route, switchTo) {
    const [, locale, type, slug] = route;
    if (!options.definitions.has(locale)) throw new LocalizationError(404, "Unknown locale.");
    let candidate = locale;
    let source;
    while (candidate !== null && !source) {
      source = current.routes.get(candidate + "/" + type + "/" + slug);
      candidate = options.definitions.get(candidate).fallback;
    }
    if (!source) throw new LocalizationError(404, "Published localized route was not found.");
    return describe(current.groups.get(source.type + "/" + source.group), switchTo ?? locale, options);
  }

  async function editorialStatus(type, group, session) {
    const signal = AbortSignal.timeout(8000);
    const identity = await cms("/v1/auth/me", signal, session);
    if (identity.authenticated !== true || !Number.isSafeInteger(identity.user?.id) || identity.user.status !== "active") {
      throw new LocalizationError(401, "An active CMS user session is required.");
    }
    const permissions = Array.isArray(identity.user.permissions) ? identity.user.permissions : [];
    if (!permits(permissions, "cms.write") && !(permits(permissions, "entries.edit") && permits(permissions, "entries.publish"))) {
      throw new LocalizationError(403, "CMS editing and publishing access is required.");
    }
    const catalog = await enforceActive(signal);
    const workflowActive = editorial && catalog.plugins.some((plugin) =>
      plugin.status === "active" && plugin.manifest?.key === "editorial_workflow");
    const candidates = editorialCandidates(await entries("&content_type=" + type, signal, session), group, options);
    if (!candidates.size) throw new LocalizationError(404, "Translation group was not found.");
    const conflicts = [];
    const states = await Promise.all([...options.definitions.keys()].map(async (locale) => {
      const records = candidates.get(locale);
      const visible = records?.filter((row) => row.status === "published" || row.status === "draft") ?? [];
      const published = visible.filter((row) => row.status === "published");
      if (visible.length > 1) conflicts.push({ locale, published: published.length, drafts: visible.length - published.length });
      const row = published.length === 1 ? published[0] : (visible.length === 1 ? visible[0] : null);
      let assignment;
      if (workflowActive && row?.status === "draft" && Number.isSafeInteger(row.id) && row.id > 0) {
        const reply = await fetchJson(editorial + "/v1/workflows/" + row.id + "?verify=current", {
          signal, headers: { authorization: "Bearer " + session }, cache: "no-store",
        });
        if (reply.status === 200) assignment = reply.data;
        else if (![403, 404].includes(reply.status)) throw new LocalizationError(503, "Editorial Workflow is unavailable.");
      }
      return { locale, state: editorialState(row, assignment) };
    }));
    return { type, group, status: states, ...(conflicts.length && { conflicts }) };
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    if (!["GET", "HEAD"].includes(request.method) || !request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1024) {
      return send(response, 404, { error: "Unknown localization route." });
    }
    const url = new URL(request.url, "http://127.0.0.1");
    const { pathname, searchParams } = url;
    const html = pathname.startsWith("/lang/") && pathPattern.exec(pathname.slice("/lang/".length));
    if (request.method === "HEAD" && !html) return send(response, 404, { error: "Unknown localization route." });
    if (pathname === "/health") return send(response, 200, { ready: true });
    const status = pathname === "/v1/status";
    if (status && (request.headers.origin || !timingSafeEqual(digest(request.headers.authorization ?? ""), admin))) {
      return send(response, 401, { error: "The Localization status bearer is required." });
    }
    if (status) return aggregate(response);
    const seo = pathname === "/v1/seo/variants";
    const resolveRoute = pathname.startsWith("/v1/resolve/") && pathPattern.exec(pathname.slice("/v1/resolve/".length));
    const group = pathname.startsWith("/v1/groups/") && groupPattern.exec(pathname.slice("/v1/groups/".length));
    const editorialGroup = pathname.startsWith("/v1/editorial/groups/") && groupPattern.exec(pathname.slice("/v1/editorial/groups/".length));
    const menu = /^\/v1\/navigation\/([a-z][a-z0-9-]{0,23})$/u.exec(pathname);
    if (!html && !resolveRoute && !group && !editorialGroup && !menu && !seo && pathname !== "/sitemap.xml") {
      return send(response, 404, { error: "Unknown localization route." });
    }
    if (waiting >= 16) return send(response, 429, { error: "Localization is busy." }, undefined, { "retry-after": "2" });
    waiting += 1;
    try {
      if (editorialGroup) {
        const session = sessionPattern.exec(request.headers.authorization ?? "")?.[1];
        if (!session || request.headers.origin) throw new LocalizationError(401, "A CMS user session is required.");
        return send(response, 200, await editorialStatus(editorialGroup[1], editorialGroup[2], session));
      }
      if (menu) {
        await enforceActive(AbortSignal.timeout(4000));
        return send(response, 200, navigation(menu[1], options));
      }
      const filters = group ? ["locale", "exact"] : resolveRoute ? ["switch_to"] : null;
      if (filters && (new Set(searchParams.keys()).size !== searchParams.size ||
          [...searchParams.keys()].some(key => !filters.includes(key)))) {
        throw new LocalizationError(400, "Unknown or repeated localization filter.");
      }
      const current = await projection();
      if (seo) {
        const variants = [...current.routes.values()].filter(item => item.indexable).map(({ type, slug, path, url }) =>
          ({ type, slug, path, canonical: url }));
        return send(response, 200, { schema: "kujo.cms.localization.seo/v1", variants });
      }
      if (pathname === "/sitemap.xml") return send(response, 200, sitemap(current, options), "application/xml; charset=utf-8");
      const exact = searchParams.get("exact");
      if (group && exact !== null && !["true", "false"].includes(exact)) throw new LocalizationError(400, "exact must be true or false.");
      const result = group ? describe(current.groups.get(group[1] + "/" + group[2]), searchParams.get("locale") ?? options.default, options, { exact: exact === "true" })
        : resultForRoute(current, html || resolveRoute, html ? null : searchParams.get("switch_to"));
      if (!html) return send(response, 200, { ...result, navigation: navigation(result.resolved_locale, options) });
      if (pathname !== result.translation.path) return send(response, 302, "", "text/plain", { location: result.translation.path });
      const record = await cms("/v1/entries/by-slug/" + result.translation.type + "/" + result.translation.slug, AbortSignal.timeout(4000));
      const fresh = buildProjection([record], options, site).routes.get(result.translation.path.slice("/lang/".length));
      if (!fresh || fresh.group !== result.translation.group) throw new LocalizationError(404, "Published localized route changed.");
      const groupWithFreshRecord = new Map(current.groups.get(fresh.type + "/" + fresh.group));
      groupWithFreshRecord.set(fresh.locale, fresh);
      const verified = describe(groupWithFreshRecord, fresh.locale, options, { exact: true });
      return send(response, 200, article(verified, record, options.definitions.get(fresh.locale)), "text/html; charset=utf-8",
        { "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof LocalizationError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Localization could not complete the request." });
    } finally {
      waiting -= 1;
    }
  });
  server.maxConnections = 64;
  return server;
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let length = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      length += chunk.length;
      if (length > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const configuration = await loadConfiguration(process.env.LOCALIZATION_CONFIG ?? "examples/locales.json");
  const server = createLocalizationServer({
    cmsOrigin: process.env.LOCALIZATION_CMS_ORIGIN ?? "http://127.0.0.1:4200", siteOrigin: process.env.LOCALIZATION_SITE_ORIGIN,
    statusBearer: process.env.LOCALIZATION_STATUS_BEARER, configuration,
    editorialOrigin: process.env.LOCALIZATION_EDITORIAL_ORIGIN,
  });
  const host = process.env.LOCALIZATION_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.LOCALIZATION_PORT ?? 4336), host, () => console.log("Localization listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
