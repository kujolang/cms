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
  let rows = [{ ...item("en", "shore"), id: 4 }];
  let cursorOverride;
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
      data = { items: rows, total: cursorOverride ? rows.length + 1 : rows.length, next_cursor: cursorOverride };
    } else if (path === "/v1/entries/by-slug/article/shore") {
      data = { ...item("en", "shore", { noindex: true }), id: 4, body: "Updated publication." };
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

  const ambiguous = await request("/v1/groups/article/coast?locale=en&locale=fr");
  assert.equal(ambiguous.status, 400);
  await ambiguous.json();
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

  const served = await request("/lang/en/article/shore");
  assert.equal(served.status, 200);
  const markup = await served.text();
  assert.match(markup, /name="robots" content="noindex"/u);
  assert.doesNotMatch(markup, /hreflang=/u);
  assert.match(markup, /Updated publication/u);
  cursorOverride = 3;
  const drift = await request("/v1/groups/article/coast");
  assert.equal(drift.status, 503);
  assert.match((await drift.json()).error, /cursor/u);
  cursorOverride = undefined;
  rows = [];
  assert.equal((await request("/v1/groups/article/coast")).status, 404);
  assert.deepEqual(await (await request("/v1/status", headers)).json(), { groups: 0, translations: 0, rejected: 0 });
});

test("right-to-left scripts infer direction while explicit direction remains authoritative", () => {
  const configured = localesFrom({ default: "ar", locales: [
    { prefix: "ar", tag: "ar", label: "العربية" },
    { prefix: "he", tag: "he", label: "עברית", dir: "ltr" },
  ] });
  assert.equal(configured.definitions.get("ar").dir, "rtl");
  assert.equal(configured.definitions.get("he").dir, "ltr");
});

test("an explicit x-default locale may differ from the routing default or be disabled", () => {
  for (const x_default of ["fr", null]) {
    const configured = localesFrom({ default: "en", x_default, locales: [
      { prefix: "en", tag: "en", label: "English" }, { prefix: "fr", tag: "fr", label: "French" },
    ] });
    const projection = buildProjection([item("en", "shore"), item("fr", "cote")], configured, site);
    const group = projection.groups.values().next().value;
    const chosen = describe(group, "en", configured);
    assert.equal(chosen.resolved_locale, "en");
    assert.equal(chosen.alternates.find(row => row.hreflang === "x-default")?.href,
      x_default === null ? undefined : site + "/lang/fr/article/cote");
  }
});

test("exact lookup refuses fallback without changing the normal caller", () => {
  const projection = buildProjection([item("en", "shore"), item("fr", "cote")], options, site);
  const group = projection.groups.values().next().value;
  assert.equal(describe(group, "fr-ca", options).resolved_locale, "fr");
  assert.throws(() => describe(group, "fr-ca", options, { exact: true }), { status: 404 });
});

test("a noindex version remains switchable and suppresses its hreflang links", () => {
  const en = item("en", "shore");
  const localized = item("fr", "cote");
  localized.meta_json = JSON.stringify({ ...JSON.parse(localized.meta_json), seo: { noindex: true } });
  const group = buildProjection([en, localized], options, site).groups.values().next().value;
  assert.equal(describe(group, "en", options).switches.length, 2);
  assert.deepEqual(describe(group, "fr", options).alternates, []);
});

test("the sitemap serializes in URL order independent of CMS input order", () => {
  const rows = [item("fr", "cote"), item("en", "shore")];
  assert.equal(sitemap(buildProjection(rows, options, site), options), sitemap(buildProjection(rows.reverse(), options, site), options));
});
