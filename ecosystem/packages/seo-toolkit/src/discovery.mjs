const publicSegment = "[a-z0-9][a-z0-9_-]{0,159}";
const pathPattern = new RegExp(`^/(?:${publicSegment}(?:/${publicSegment}){0,3})?/?$`, "u");
const privateNamespaces = new Set(["api", "cms", "admin", "account", "v1", "login", "checkout", "receipt", "downloads"]);
const options = signal => ({ credentials: "omit", redirect: "manual", signal });

export function discoveryPath(value, site) {
  if (typeof value !== "string" || value.length > 2048 || value.startsWith("//") || value.includes("\\")) return null;
  try {
    const url = new URL(value, site);
    const [, first, , localized] = url.pathname.split("/");
    const scopedPrivate = privateNamespaces.has(first) || (first === "lang" && privateNamespaces.has(localized));
    if (url.origin !== site || url.username || url.password || url.search || url.hash ||
        !pathPattern.test(url.pathname) || scopedPrivate) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

async function readText(response, maximum) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing discovery body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      total += value.length;
      if (total > maximum) {
        throw new Error("Discovery document exceeds its configured limit");
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

export async function menuLinks(cms, site, signal, fetcher) {
  async function collection(path, limit) {
    const response = await fetcher(cms + path + "?limit=" + limit, options(signal));
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("Public navigation is unavailable");
    }
    const envelope = JSON.parse(await readText(response, 512 * 1024));
    if (envelope.ok !== true || !Array.isArray(envelope.data?.items) ||
        envelope.data.items.length > limit || !Number.isSafeInteger(envelope.data.total) ||
        envelope.data.total < envelope.data.items.length) {
      throw new Error("Unexpected navigation collection");
    }
    return envelope.data;
  }
  try {
    const menus = await collection("/v1/menus", 100);
    const selected = ["header", "footer"].map(location => menus.items.find(item => item.location === location));
    const pages = await Promise.all(selected.filter(item => Number.isSafeInteger(item?.id) && item.id > 0)
      .map(item => collection(`/v1/menus/${item.id}/items`, 200)));
    const links = pages.flatMap(page => page.items.map(item => discoveryPath(item?.url, site))).filter(Boolean);
    return {
      available: true, paths: [...new Set(links)].sort(),
      truncated: menus.items.length < menus.total || pages.some(page => page.items.length < page.total),
    };
  } catch {
    return { available: false, paths: [], truncated: true };
  }
}

const sitemapDocument = /^\/(?:(?:[a-z0-9_-]+\/){0,2}[a-z0-9_-]+\.xml|sitemaps\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)?)$/u;
const localName = "(?:[A-Za-z_][A-Za-z0-9_.-]*:)?";
const sitemapRoot = new RegExp(`<${localName}(urlset|sitemapindex)(?:\\s|>)`, "u");
const locationOpen = new RegExp(`<${localName}loc(?:\\s|>)`, "gu");
const locationElement = new RegExp(`<${localName}loc\\s*>\\s*([^<>]{1,2048}?)\\s*</${localName}loc\\s*>`, "gu");

function locations(xml) {
  const markup = xml.replace(/<!--[\s\S]*?-->/gu, "");
  if (/<!DOCTYPE|<!ENTITY|<!--|<!\[CDATA\[/iu.test(markup)) throw new Error("Unsupported sitemap document");
  const kind = sitemapRoot.exec(markup)?.[1];
  if (!kind) throw new Error("Unknown sitemap document");
  const values = [];
  for (const [, location] of markup.matchAll(locationElement)) {
    if (values.length === 1000) return { kind, values, truncated: true };
    values.push(location.replaceAll("&amp;", "&"));
  }
  const truncated = values.length !== [...markup.matchAll(locationOpen)].length;
  return { kind, values, truncated };
}

export async function sitemapLinks(site, signal, fetcher) {
  async function document(path) {
    const response = await fetcher(site + path, options(signal));
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("Sitemap document unavailable");
    }
    return locations(await readText(response, 512 * 1024));
  }
  try {
    const index = await document("/sitemap.xml");
    const paths = new Set();
    if (index.kind === "urlset") {
      for (const url of index.values) {
        const path = discoveryPath(url, site);
        if (path) paths.add(path);
      }
      return { available: true, documents: 1, paths, truncated: index.truncated };
    }
    const children = new Set();
    let truncated = index.truncated;
    for (const value of index.values) {
      let target;
      try { target = new URL(value); } catch { truncated = true; continue; }
      if (target.origin !== site) continue;
      const path = target.pathname;
      const first = path.split("/")[1];
      if (target.username || target.password || target.search || target.hash || privateNamespaces.has(first) ||
          path === "/sitemap.xml" || !sitemapDocument.test(path)) {
        truncated = true;
        continue;
      }
      children.add(path);
    }
    truncated ||= children.size > 8;
    let documents = 1;
    for (const path of [...children].slice(0, 8)) {
      try {
        const child = await document(path);
        if (child.kind !== "urlset") {
          truncated = true;
          continue;
        }
        documents += 1;
        truncated ||= child.truncated;
        for (const url of child.values) {
          const publicPath = discoveryPath(url, site);
          if (publicPath) paths.add(publicPath);
        }
      } catch {
        truncated = true;
      }
    }
    return { available: true, documents, paths, truncated };
  } catch {
    return { available: false, documents: 0, paths: new Set(), truncated: true };
  }
}
