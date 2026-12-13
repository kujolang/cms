import { menuLinks } from "../src/discovery.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { auditEntries, auditSite, renderMetadata } from "../src/index.mjs";

const origin = "https://site.example";
const cms = "https://cms.example";
const posts = [
  { title: "Harbor lantern route", slug: "harbor-route", excerpt: "Walk a coastal route near the harbor lantern.", body: "See [old port](/article/old-port) and [external](https://external.example/article/x).", seo: {} },
  { title: "Harbor lantern maps", slug: "harbor-maps", excerpt: "Maps for the harbor lantern walk.", body: "Forecast.", seo: { title: "Harbor lantern route", description: "Maps" } },
  { title: "Private weather notes", slug: "private", status: "draft", seo: {} },
  { title: "Review day notes", slug: "review", seo: { noindex: true } },
].map(item => ({ status: "published", content_type_key: "article", ...item, meta_json: JSON.stringify({ seo: item.seo }) }));

test("audits published indexable pages and ranks useful same-site links", () => {
  const report = auditEntries(posts, origin);
  assert.equal(report.audited, 2);
  const [route] = report.pages;
  assert.deepEqual(route.unchecked_links, ["/article/old-port"]);
  assert.equal(route.suggestions[0].path, "/article/harbor-maps");
  assert.ok(route.recommendations.some(item => item.code === "duplicate_title"));
  assert.ok(auditEntries(posts, origin, { truncated: true }).pages.every(page => page.recommendations.every(issue => issue.code !== "orphan")));
});

test("distinguishes confirmed broken links and never probes a third-party origin", async () => {
  const visited = [];
  const result = await auditSite({ cmsOrigin: cms, siteOrigin: origin, probe: true, fetcher: async (url, options) => {
    visited.push([url, options.method]);
    if (url.startsWith(cms + "/v1/entries?")) return Response.json({ ok: true, data: { items: posts, total: posts.length } });
    assert.equal(url, origin + "/article/old-port");
    assert.equal(options.redirect, "manual");
    return new Response(null, { status: 404 });
  } });
  assert.deepEqual(result.pages[0].broken_links, ["/article/old-port"]);
  assert.equal(visited.length, 2);
});

test("operator can bound and inspect inventory coverage without incomplete orphan advice", async () => {
  const listing = Array.from({ length: 30 }, (_, index) => ({ ...posts[0], slug: "audit-page-" + index }));
  const requested = [];
  const fetcher = async url => {
    const query = new URL(url).searchParams;
    const offset = Number(query.get("offset"));
    const limit = Number(query.get("limit"));
    assert.equal(query.get("sort_by"), "id");
    requested.push([offset, limit]);
    return Response.json({ ok: true, data: { items: listing.slice(offset, offset + limit), total: listing.length } });
  };
  const report = await auditSite({ cmsOrigin: cms, siteOrigin: origin, maxEntries: 26, fetcher });
  assert.deepEqual(requested, [[0, 25], [25, 1]]);
  assert.deepEqual(report.entry_coverage, { limit: 26, collected: 26, reported_total: 30, stable: true });
  assert.equal(report.truncated, true);
  assert.ok(report.pages.every(page => page.recommendations.every(issue => issue.code !== "orphan")));
  await assert.rejects(auditSite({ cmsOrigin: cms, siteOrigin: origin, maxEntries: 201, fetcher }), /maxEntries/u);
});

test("metadata templates accept four literal tokens and return bounded plain text", () => {
  const template = { title: "{title} | {site}", description: "{excerpt}" };
  assert.equal(renderMetadata(template, { title: "Update", site: "Publication", excerpt: "Spring" }).title, "Update | Publication");
  assert.throws(() => renderMetadata({ ...template, title: "{constructor}" }, {}), /Unknown/);
  assert.throws(() => renderMetadata(template, { title: "x".repeat(161), site: "Publication", excerpt: "Spring" }), /rendered/);
});

test("localized audits reject ambiguous and off-site canonical projections", async () => {
  const canonical = { type: "article", slug: "harbor-route", path: "/lang/en/article/harbor-route",
    canonical: origin + "/lang/en/article/harbor-route" };
  const localizationOrigin = "https://localization.example";
  const entries = [{ ...posts[0], meta_json: JSON.stringify({ localization: { schema: "kujo.cms.localization/v1", locale: "en" } }) }];
  function fetcher(variants) {
    return async (url, options) => {
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      if (url.startsWith(cms + "/v1/entries?")) return Response.json({ ok: true, data: { items: entries, total: 1 } });
      assert.equal(url, localizationOrigin + "/v1/seo/variants");
      return Response.json({ schema: "kujo.cms.localization.seo/v1", variants });
    };
  }
  const options = { cmsOrigin: cms, siteOrigin: origin, localizationOrigin };
  const report = await auditSite({ ...options, fetcher: fetcher([canonical]) });
  assert.equal(report.pages[0].path, canonical.path);
  await assert.rejects(auditSite({ ...options, fetcher: fetcher([canonical, canonical]) }), /Duplicate/);
  await assert.rejects(auditSite({ ...options, fetcher: fetcher([{ ...canonical,
    canonical: "https://foreign.invalid" + canonical.path }]) }), /Invalid localized canonical URL/);
});

test("duplicated metadata descriptions normalize case and spacing", () => {
  const entries = posts.slice(0, 2).map((post, index) => ({ ...post,
    meta_json: JSON.stringify({ seo: { description: index ? "Same useful copy" : "SAME  useful copy" } }) }));
  assert.ok(auditEntries(entries, origin).pages.every(page => page.recommendations.some(issue => issue.code === "duplicate_description")));
});

test("self-links cannot hide an orphan", () => {
  const page = { ...posts[0], body: "[Self](/article/harbor-route#summary)" };
  assert.ok(auditEntries([page], origin).pages[0].recommendations.some(issue => issue.code === "orphan"));
  assert.ok(!auditEntries([page], origin, { navPaths: ["/article/harbor-route"] }).pages[0].recommendations.some(issue => issue.code === "orphan"));
});

test("a limited link source suppresses unsupported orphan conclusions", () => {
  const entry = { ...posts[0], body: Array.from({ length: 51 }, (_, i) => "[Item](/article/link-" + i + ")").join(" ") };
  const report = auditEntries([entry], origin);
  assert.equal(report.link_sources_truncated, 1);
  assert.ok(!report.pages[0].recommendations.some(issue => issue.code === "orphan"));
});

test("redirects are reported separately and probe coverage exposes its budget", async () => {
  const entry = { ...posts[0], body: Array.from({ length: 32 }, (_, i) => "[Item](/article/link-" + String(i).padStart(2,"0") + ")").join(" ") };
  const report = await auditSite({ cmsOrigin: cms, siteOrigin: origin, probe: true, fetcher: async (url, options) => {
    if (url.startsWith(cms)) return Response.json({ ok: true, data: { items: [entry], total: 1 } });
    assert.equal(options.redirect, "manual");
    if (url.endsWith("00")) return new Response(null, { status: 302, headers: { location: "https://foreign.invalid" } });
    if (url.endsWith("01")) throw new Error("Timed out");
    if (url.endsWith("02")) return new Response(null, { status: 429 });
    if (url.endsWith("03")) return new Response(null, { status: 503 });
    return new Response(null, { status: 200 });
  } });
  assert.deepEqual(report.pages[0].redirected_links, ["/article/link-00"]);
  assert.ok(report.pages[0].unchecked_links.includes("/article/link-00"));
  assert.ok(report.pages[0].unchecked_links.includes("/article/link-01"));
  assert.ok(report.pages[0].unchecked_links.includes("/article/link-02"));
  assert.ok(report.pages[0].unchecked_links.includes("/article/link-03"));
  assert.deepEqual(report.probe_coverage, { eligible: 32, attempted: 30, unavailable: 3, truncated: true });
});

test("malformed navigation bytes do not produce a complete discovery report", async () => {
  const { menuLinks } = await import("../src/discovery.mjs");
  const buffer = Buffer.concat([Buffer.from('{"ok":true,"data":{"items":[],"total":0},"note":"'), Buffer.of(255), Buffer.from('"}')]);
  const result = await menuLinks(cms, origin, undefined, async () => new Response(buffer));
  assert.deepEqual(result, { available: false, paths: [], truncated: true });
});

test("duplicate checks and link suggestions handle canonical equivalence and marked words", () => {
  const entries = [
    { ...posts[0], title: "किरण अभ्यास", slug: "first", excerpt: "", meta_json: '{"seo":{"title":"Élodie"}}' },
    { ...posts[0], title: "किरण अभ्यास", slug: "second", excerpt: "", meta_json: '{"seo":{"title":"E\\u0301lodie"}}' },
    { ...posts[0], title: "कुरण अभ्यास", slug: "third", excerpt: "", meta_json: "{}" },
  ];
  const [first] = auditEntries(entries, origin).pages;
  assert.ok(first.recommendations.some(item => item.code === "duplicate_title"));
  assert.deepEqual(first.suggestions.map(item => item.path), ["/article/second"]);
});

test("an inconsistent navigation total cannot support complete discovery conclusions", async () => {
  for (const total of [-1, 0]) {
    const response = await menuLinks(cms, origin, undefined, async () =>
      Response.json({ ok: true, data: { items: [{ id: 1, location: "header" }], total } }));
    assert.deepEqual(response, { available: false, paths: [], truncated: true });
  }
});
