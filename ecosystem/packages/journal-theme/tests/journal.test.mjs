import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createJournal } from "../server.mjs";

const publication = {
  id: 3, content_type_key: "article", slug: "tide", status: "published",
  title: "When the tide goes out", excerpt: "A walk before the town wakes.",
  body: "The light changed.\n\n<script>alert('untrusted')</script>",
  published_at: "1796826713.360", author_id: "mara", terms: [{ id: 15 }],
  meta_json: JSON.stringify({
    author_name: "Mara", cover_image: "/assets/low-tide.webp",
    cover_alt: 'Wet boards from "before"',
    seo: { title: "Reading the shore", canonical_url: "javascript:alert(1)" },
  }),
};
const privateEntry = { ...publication, id: 5, slug: "private", status: "draft", body: "Draft message" };

async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

const pageList = (items) => ({ items, total: items.length });

async function fixture(t, { broken = false, activeKey = "journal", items = [publication], detail = publication } = {}) {
  const requests = [];
  let leakedCredentials = false;
  const upstream = createServer((req, res) => {
    if (req.headers.authorization || req.headers.cookie) leakedCredentials = true;
    const url = new URL(req.url, "http://fixture.test");
    requests.push(url);
    const results = {
      "/v1/themes/active": { theme_key: activeKey, config_json: '{"settings":{"site_title":"Mara’s Journal","articles_per_page":2}}' },
      "/v1/menus": pageList([{ id: 1, location: "header" }]),
      "/v1/menus/1/items": pageList([
        { id: 1, label: "Essays", url: "/archive" },
        { id: 2, label: "Bad link", url: "javascript:alert(1)" },
      ]),
      "/v1/entries": pageList(items),
      "/v1/entries/by-slug/article/tide": detail,
      "/v1/entries/by-slug/article/private": privateEntry,
      "/v1/entries/by-slug/page/author-mara": {
        id: 8, content_type_key: "page", slug: "author-mara", status: "published",
        title: "Mara Ellison", body: "A walking writer.",
      },
      "/v1/entries/3": detail,
      "/v1/taxonomies": pageList([{ id: 2, taxonomy_key: "tag" }]),
      "/v1/taxonomies/2/terms": pageList([{ id: 15, name: "Walking", slug: "walking" }]),
      "/v1/webmcp/search": pageList([]),
    };
    const result = results[url.pathname];
    if (url.pathname === "/rss/content-type/article") {
      res.writeHead(200, { "Content-Type": "application/rss+xml" });
      return res.end("<rss/>");
    }
    res.writeHead(broken ? 500 : result ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: Boolean(result) && !broken, data: result }));
  });
  const cmsOrigin = await listen(upstream, t);
  const server = createJournal({ cmsOrigin, siteOrigin: "https://journal.example", onError: () => {} });
  return { url: await listen(server, t), requests, checkCredentials: () => assert.equal(leakedCredentials, false) };
}

test("home reads published content, safe CMS menus and active Journal settings", async (t) => {
  const { url, requests, checkCredentials } = await fixture(t, { items: [publication, privateEntry] });
  const response = await fetch(url, { headers: { Authorization: "Bearer omitted", Cookie: "omit=1" } });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /Mara’s Journal/);
  assert.match(body, /When the tide goes out/);
  assert.match(body, /href="\/archive"\s*>Essays/);
  assert.doesNotMatch(body, /Bad link|Draft message|article\/private/);
  assert.equal(requests.find(({ pathname }) => pathname === "/v1/entries").searchParams.get("limit"), "2");
  checkCredentials();
});

test("detail uses safe public metadata, text rendering, structured data and taxonomy links", async (t) => {
  const { url } = await fixture(t);
  const response = await fetch(`${url}/article/tide`, { headers: { Host: "evil.example" } });
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy"), /script-src 'self'/);
  assert.match(body, /Reading the shore/);
  assert.match(body, /2026-12-09T14:31:53.360Z/);
  const [, encoded] = body.match(/<script type="application\/ld\+json">(.+?)<\/script>/u);
  assert.deepEqual(JSON.parse(encoded), {
    "@context": "https://schema.org", "@type": "BlogPosting", headline: publication.title,
    description: publication.excerpt, datePublished: "2026-12-09T14:31:53.360Z",
    author: { "@type": "Person", name: "Mara" }, image: "https://journal.example/assets/low-tide.webp",
    url: "https://journal.example/article/tide", mainEntityOfPage: "https://journal.example/article/tide",
  });
  assert.match(body, /&lt;script&gt;alert/);
  assert.match(body, /href="\/tag\/walking"/);
  assert.doesNotMatch(body, /<script>alert|javascript:alert|evil.example/);
});

test("private, missing, and unsupported routes have a public recovery page", async (t) => {
  const { url, requests } = await fixture(t);
  for (const path of ["/article/private", "/article/nope", "/v1/users", "/article/tide/extra"]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 404);
    const body = await response.text();
    assert.match(body, /Return home/);
    assert.doesNotMatch(body, /application\/ld\+json/);
  }
  assert(!requests.some(({ pathname }) => pathname === "/v1/users" || pathname === "/v1/entries/5"));
});

test("an explicitly noindex article has no structured data", async (t) => {
  const detail = { ...publication, meta_json: '{"seo":{"noindex":true}}' };
  const { url } = await fixture(t, { detail });
  const response = await fetch(`${url}/article/tide`);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /content="noindex,follow"/);
  assert.doesNotMatch(body, /application\/ld\+json/);
});

test("multiword search, author profiles, tags, empty states and package assets", async (t) => {
  const { url, requests } = await fixture(t, { activeKey: "field_notes" });
  const checks = [
    ["/archive?q=the+tide", /When the tide goes out/],
    ["/archive?q=xyzzy", /No essays found/],
    ["/author/mara", /A walking writer\./],
    ["/tag/walking", /When the tide goes out/],
    ["/assets/journal.css", /\.site-header/],
  ];
  for (const [path, pattern] of checks) {
    const response = await fetch(url + path);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, pattern);
    assert.doesNotMatch(body, /Mara’s Journal/);
  }
  assert(!requests.some(({ searchParams }) => searchParams.has("q")));
});

test("read-only discovery and failure status", async (t) => {
  const { url, requests } = await fixture(t);
  assert.equal(await (await fetch(`${url}/rss.xml`)).text(), "<rss/>");
  const sitemap = await fetch(`${url}/sitemap.xml`);
  assert.match(await sitemap.text(), /https:\/\/journal.example\/sitemaps\/content-type\/article/);
  assert.equal((await fetch(`${url}/v1/webmcp/search?q=inlet+walk`)).status, 200);
  assert.equal(requests.find(({ pathname }) => pathname === "/v1/webmcp/search").searchParams.get("q"), "inlet walk");
  assert.equal((await fetch(`${url}/v1/webmcp/search`, { method: "POST" })).status, 405);
  const broken = await fixture(t, { broken: true });
  const response = await fetch(broken.url);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "30");
  assert.match(await response.text(), /temporarily unavailable/);
});
