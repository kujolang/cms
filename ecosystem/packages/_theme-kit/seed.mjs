import { readFile } from "node:fs/promises";
import { origin, responseText, slugPattern } from "./cms.mjs";

export async function seed(root, args = process.argv.slice(2)) {
  const cmsOrigin = origin(process.env.CMS_BASE_URL || "http://127.0.0.1:4200");
  const token = process.env.CMS_API_TOKEN;
  if (!token || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(cmsOrigin).hostname)) {
    throw new TypeError("Set a CMS_API_TOKEN for an isolated loopback development instance");
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== "--apply")) {
    throw new TypeError("Usage: npm run seed [-- --apply]");
  }
  const apply = args.includes("--apply");
  const fixture = JSON.parse(await readFile(new URL("demo/content.json", root), "utf8"));

  async function request(path, body, allowMissing = false) {
    const response = await fetch(new URL(path, cmsOrigin), {
      signal: AbortSignal.timeout(5000), redirect: "error", method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (allowMissing && response.status === 404) { await response.body?.cancel(); return null; }
    const data = JSON.parse(await responseText(response));
    if (!response.ok || data.ok !== true) throw new Error(`${path}: HTTP ${response.status} (${data.error?.code || "unknown"})`);
    return data.data;
  }

  async function list(path) {
    const result = [];
    for (let offset = 0; offset <= 10_000; offset += 100) {
      const page = await request(`${path}?limit=100&offset=${offset}`);
      result.push(...page.items);
      if (result.length >= page.total) return result;
      if (!page.items.length) break;
    }
    throw new Error(`Unable to inspect existing records for ${path}`);
  }

  async function ensure(path, label, existing, body) {
    if (existing) { console.log(`Preserved ${label}`); return existing; }
    if (!apply) { console.log(`Would create ${label}`); return null; }
    const row = await request(path, body);
    console.log(`Created ${label}`);
    return row;
  }

  const knownTypes = await list("/v1/content-types");
  for (const type of fixture.contentTypes || []) {
    await ensure("/v1/content-types", type.type_key, knownTypes.find((row) => row.type_key === type.type_key), type);
  }
  const taxonomies = await list("/v1/taxonomies");
  const termIds = new Map();
  for (const [rawKey, terms] of Object.entries(fixture.terms || {})) {
    const taxonomy = taxonomies.find((item) => item.taxonomy_key === rawKey);
    if (!taxonomy) throw new Error(`Missing CMS taxonomy: ${rawKey}`);
    const path = `/v1/taxonomies/${taxonomy.id}/terms`;
    const existing = await list(path);
    for (const term of terms) {
      const row = await ensure(path, `${rawKey}/${term.slug}`, existing.find((item) => item.slug === term.slug), term);
      if (row) termIds.set(`${rawKey}:${term.slug}`, row.id);
    }
  }
  const now = Date.now() / 1000;
  for (const { daysAgo = 0, terms = [], ...entry } of fixture.entries) {
    const { content_type_key: type, slug } = entry;
    if (!slugPattern.test(type) || !slugPattern.test(slug)) throw new TypeError("Invalid demo content key");
    const path = `${type}/${slug}`;
    const existing = await request(`/v1/entries/by-slug/${path}`, undefined, true);
    const termIdsForEntry = terms.map((term) => termIds.get(term));
    if (apply && termIdsForEntry.some((id) => !id)) throw new Error(`Missing demo term for ${path}`);
    await ensure("/v1/entries", path, existing, {
      ...entry, status: "published", published_at: (now - daysAgo * 86400).toFixed(3), term_ids: termIdsForEntry,
    });
  }
}
