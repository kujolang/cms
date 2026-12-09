import { fetchJson, origin } from "./http.mjs";

export function createSearchClient(serviceOrigin) {
  const url = origin(serviceOrigin) + "/v1/search?";
  return async function search(query, { type, lang, taxonomy, term, limit } = {}) {
    const params = new URLSearchParams({ q: query });
    for (const [key, value] of Object.entries({ type, lang, taxonomy, term, limit })) {
      if (value !== undefined) params.set(key, String(value));
    }
    const reply = await fetchJson(url + params, { maxBytes: 64 * 1024, signal: AbortSignal.timeout(6_000) });
    if (reply.status !== 200 || !Array.isArray(reply.data?.results)) {
      throw new Error("Search returned HTTP " + reply.status + ".");
    }
    return reply.data;
  };
}
