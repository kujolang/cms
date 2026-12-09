import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProjection, describe, localesFrom, navigation, sitemap } from "../src/locales.mjs";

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
