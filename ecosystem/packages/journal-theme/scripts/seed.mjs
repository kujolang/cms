import { readFile } from "node:fs/promises";
import { publicUrl, readBounded } from "../app/cms.mjs";

const origin = publicUrl(process.env.CMS_BASE_URL, "http://127.0.0.1:4200");
const token = process.env.CMS_API_TOKEN;
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply")) throw new Error("Usage: npm run seed [-- --apply]");
const apply = args.includes("--apply");
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname)) {
  throw new Error("Journal demo import requires a loopback CMS origin");
}
if (!token) throw new Error("CMS_API_TOKEN is required for demo preview and import");

const data = JSON.parse(await readFile(new URL("../demo/content.json", import.meta.url), "utf8"));

async function request(path, body) {
  const response = await fetch(new URL(path, origin), {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const envelope = JSON.parse(await readBounded(response, 4 * 1024 * 1024));
  if (response.status === 404 && !body) return null;
  if (!response.ok || envelope.ok !== true) {
    throw new Error(`${body ? "POST" : "GET"} ${path} failed with HTTP ${response.status} (${envelope.error?.code || "unknown"})`);
  }
  return envelope.data;
}

async function list(path) {
  const result = [];
  for (let offset = 0; ; offset += 100) {
    const batch = await request(`${path}?limit=100&offset=${offset}`);
    result.push(...batch.items);
    if (result.length >= batch.total) return result;
    if (!batch.items.length || offset >= 10_000) throw new Error(`Cannot verify existing demo references at ${path}`);
  }
}

const terms = new Map();
const taxonomies = await list("/v1/taxonomies");
for (const [key, fixtures] of Object.entries(data.terms)) {
  const taxonomy = taxonomies.find((item) => item.taxonomy_key === key);
  if (!taxonomy) throw new Error(`CMS taxonomy ${key} is missing`);
  const path = `/v1/taxonomies/${taxonomy.id}/terms`;
  const existing = await list(path);
  for (const fixture of fixtures) {
    const term = existing.find((item) => item.slug === fixture.slug);
    if (term) {
      console.log(`Preserved ${key}/${fixture.slug}`);
      terms.set(fixture.slug, term.id);
    } else if (apply) {
      const created = await request(path, fixture);
      console.log(`Created ${key}/${fixture.slug}`);
      terms.set(fixture.slug, created.id);
    } else {
      console.log(`Would create ${key}/${fixture.slug}`);
    }
  }
}

const now = Date.now();
for (const { terms: termSlugs, days_ago, ...entry } of data.entries) {
  const label = `${entry.content_type_key}/${entry.slug}`;
  const existing = await request(`/v1/entries/by-slug/${label}`);
  if (existing) {
    console.log(`Preserved ${label}`);
  } else if (apply) {
    await request("/v1/entries", {
      ...entry, status: "published",
      ...(days_ago !== undefined && { published_at: (now / 1000 - days_ago * 86_400).toFixed(3) }),
      term_ids: termSlugs.map((slug) => {
        if (!terms.get(slug)) throw new Error(`Demo term ${slug} is missing`);
        return terms.get(slug);
      }),
    });
    console.log(`Created ${label}`);
  } else {
    console.log(`Would create ${label}`);
  }
}
