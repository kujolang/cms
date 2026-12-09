import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { buildProjection, describe, localesFrom, navigation, sitemap } from "../src/locales.mjs";
import { createLocalizationServer } from "../src/server.mjs";

const definitions = [
  { prefix: "en", tag: "en", label: "English", menu_key: "main" },
  { prefix: "fr", tag: "fr", label: "Français", fallback: "en" },
  { prefix: "fr-ca", tag: "fr-CA", label: "Français (Canada)", fallback: "fr" },
];
const options = localesFrom({ default: "en", locales: definitions });
const site = "https://site.example.test";
function item(locale, slug, { status = "published", noindex = false, group = "coast" } = {}) {
  return { content_type_key: "article", slug, title: slug, status,
    meta_json: JSON.stringify({ localization: { schema: "kujo.cms.localization/v1", locale, group }, seo: { noindex } }) };
}

test("validates locales, menu hints and fallback cycles", () => {
  assert.deepEqual(navigation("fr-ca", options), { requested_locale: "fr-ca", resolved_locale: "en", menu_key: "main" });
  assert.throws(() => localesFrom({ default: "en", locales: [{ ...definitions[0], fallback: "fr" }, definitions[1]] }), /cyclic/u);
  assert.throws(() => localesFrom({ default: "en", locales: [definitions[0], { ...definitions[1], tag: "en" }] }), /unique/u);
  assert.throws(() => navigation("de", options), { status: 400 });
});

test("projects exact published translations, fallback canonical and visible availability", () => {
  const projection = buildProjection([item("en", "shore"), item("fr", "cote"), item("fr-ca", "brouillon", { status: "draft" })], options, site);
  const translated = describe(projection.groups.get("article/coast"), "fr-ca", options);
  assert.equal(translated.fallback, true);
  assert.equal(translated.canonical, site + "/lang/fr/article/cote");
  assert.deepEqual(translated.alternates.map((item) => item.hreflang), ["en", "fr", "x-default"]);
  assert.equal(translated.status.at(-1).state, "unavailable");
  assert.ok(!JSON.stringify(translated).includes("brouillon"));
  assert.ok(sitemap(projection, options).includes('hreflang="x-default" href="' + site + '/lang/en/article/shore"'));
});

test("excludes conflicts, unknown locales and noindex URLs from SEO output", () => {
  const projection = buildProjection([item("en", "shore", { noindex: true }), item("fr", "cote"), item("fr", "littoral"), item("zz", "unknown")], options, site);
  assert.equal(projection.rejected, 3);
  const result = describe(projection.groups.get("article/coast"), "fr", options);
  assert.equal(result.resolved_locale, "en");
  assert.deepEqual(result.alternates, []);
  assert.ok(!sitemap(projection, options).includes("/lang/"));
});

test("cold aggregate returns without waiting for CMS and never supplies a cached public projection", { timeout: 8000 }, async (t) => {
  const token = "fixture-localization-aggregate-token";
  const headers = { authorization: "Bearer " + token };
  let rows = [item("en", "shore")];
  const firstRead = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  let reads = 0;
  const upstream = createServer(async (request, response) => {
    const path = new URL(request.url, "http://fixture.test").pathname;
    let data;
    if (path === "/v1/extensions/catalog") {
      data = { plugins: [{ status: "active", manifest: { key: "localization" } }] };
    } else if (path === "/v1/entries") {
      reads += 1;
      firstRead.resolve();
      await unblock.promise;
      data = { items: rows, total: rows.length };
    }
    response.writeHead(data ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: Boolean(data), data }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const connector = createLocalizationServer({ cmsOrigin: "http://127.0.0.1:" + upstream.address().port,
    siteOrigin: site, configuration: { default: "en", locales: definitions }, statusBearer: token });
  connector.listen(0, "127.0.0.1");
  await once(connector, "listening");
  t.after(async () => {
    unblock.resolve();
    await Promise.all([connector, upstream].map(server => new Promise(resolve => server.close(resolve))));
  });
  const base = "http://127.0.0.1:" + connector.address().port;
  const request = (path, auth = {}) => fetch(base + path, { headers: auth, signal: AbortSignal.timeout(2000) });
  const unauthorized = await request("/v1/status");
  assert.equal(unauthorized.status, 401);
  assert.equal(reads, 0);

  const cold = await request("/v1/status", headers);
  assert.equal(cold.status, 503);
  assert.equal(cold.headers.get("retry-after"), "2");
  await firstRead.promise;
  assert.equal((await request("/v1/status", headers)).status, 503);
  unblock.resolve();

  const available = await request("/v1/groups/article/coast");
  assert.equal(available.status, 200);
  assert.equal((await available.json()).translation.slug, "shore");
  const completed = await request("/v1/status", headers);
  assert.equal(completed.status, 200);
  const before = reads;
  assert.deepEqual(await completed.json(), { groups: 1, translations: 1, rejected: 0 });
  assert.equal(reads, before);

  rows = [];
  assert.equal((await request("/v1/groups/article/coast")).status, 404);
  assert.deepEqual(await (await request("/v1/status", headers)).json(), { groups: 0, translations: 0, rejected: 0 });
});
