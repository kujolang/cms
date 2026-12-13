import { canonicalPath, STATUSES } from "./rules.mjs";

const CATALOG_LIMIT = 4 * 1024 * 1024;
const CONNECTOR_LIMIT = 2_048;

async function readBoundedJson(response, maxBytes) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  let total = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function serviceOrigin(value) {
  const url = new URL(value);
  if (
    url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  ) {
    throw new Error("Supply an HTTPS origin or a loopback HTTP origin for local development.");
  }
  return url.origin;
}

/**
 * Wrap a public site's server-side (Request) => Response renderer.
 * Only trusted deployment configuration supplies origins and credentials.
 */
export function withRedirectManager(render, { cmsOrigin, connectorOrigin, frontendBearer, fetcher = fetch } = {}) {
  const catalogUrl = serviceOrigin(cmsOrigin) + "/v1/extensions/catalog";
  const connectorUrl = serviceOrigin(connectorOrigin) + "/v1/fallback";
  if (typeof frontendBearer !== "string" || frontendBearer.length < 32) throw new Error("A frontend connector bearer is required.");

  return async function renderWithRedirects(request) {
    const rendered = await render(request);
    if (rendered.status !== 404 || !["GET", "HEAD"].includes(request.method)) return rendered;

    try {
      const source = canonicalPath(new URL(request.url).pathname);
      const options = { signal: AbortSignal.timeout(800), redirect: "error" };
      const catalog = await readBoundedJson(await fetcher(catalogUrl, options), CATALOG_LIMIT);
      if (!Array.isArray(catalog?.data?.plugins) || !catalog.data.plugins.some((entry) => (
        entry.status === "active" && entry.manifest?.key === "redirect_manager" && /^1\./u.test(entry.manifest.version)
      ))) return rendered;

      const outcome = await readBoundedJson(await fetcher(connectorUrl, {
        ...options,
        method: "POST",
        headers: { authorization: "Bearer " + frontendBearer, "content-type": "application/json" },
        body: JSON.stringify({ source, record: request.method === "GET" }),
      }), CONNECTOR_LIMIT);
      if (!STATUSES.includes(outcome?.redirect?.status)) return rendered;

      const target = canonicalPath(outcome.redirect.target);
      if (target === source || target !== outcome.redirect.target) return rendered;
      void rendered.body?.cancel().catch(() => {});
      return new Response(null, {
        status: outcome.redirect.status,
        headers: { location: target, "cache-control": "no-store" },
      });
    } catch {
      return rendered;
    }
  };
}
