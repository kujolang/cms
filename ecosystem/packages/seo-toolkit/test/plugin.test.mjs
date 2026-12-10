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
