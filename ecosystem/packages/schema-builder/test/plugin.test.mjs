import assert from "node:assert/strict";
import { test } from "node:test";
import { entryJsonLdScript, jsonLdScript, previewEntrySchema, structuredData } from "../src/index.mjs";
import fixture from "../examples/article.json" with { type: "json" };

const origin = "https://publication.test";
const org = { name: "Example Org", url: "/" };
const address = { streetAddress: "21 River Way", addressLocality: "Halcyon", postalCode: "45020", addressCountry: "US" };

test("compiles all six portable models with named nested types and resolved URLs", () => {
  const offer = { price: "45.00", priceCurrency: "USD", url: "/catalog/coat", availability: "InStock" };
  const inputs = [
    fixture,
    { type: "Organization", fields: org },
    { type: "Product", fields: { name: "Winter coat", offers: offer } },
    { type: "Event", fields: { name: "Workshop", startDate: "2026-09-09T18:00:00-04:00", location: { name: "Library", address } } },
    { type: "Course", fields: { name: "Weather maps", description: "An evening introduction", provider: org } },
    { type: "LocalBusiness", fields: { name: "Repair Shop", url: "/", address } },
  ];
  for (const input of inputs) assert.equal(structuredData(input, origin)["@type"], input.type);
  assert.equal(structuredData(fixture, origin).author.url, origin + "/author/avery-ramos");
  assert.equal(structuredData(inputs[2], origin).offers.price, "45.00");
  assert.equal(structuredData(inputs[3], origin).location.address["@type"], "PostalAddress");
});

test("rejects arbitrary scripts, properties, URLs, non-calendar dates and float prices", () => {
  for (const fields of [
    { ...fixture.fields, mainEntityOfPage: "javascript:alert(0)" },
    { ...fixture.fields, datePublished: "2026-02-31" },
    { ...fixture.fields, "@context": "https://example.test" },
    { ...fixture.fields, dateModified: "2025-01-01" },
  ]) assert.throws(() => structuredData({ ...fixture, fields }, origin), TypeError);
  assert.throws(() => structuredData({ type: "Product", fields: { name: "Coat", offers: { price: 12.1, priceCurrency: "USD", url: "/" } } }, origin), /decimal/);
});

test("script closes only once and escaped text round-trips as JSON", () => {
  const headline = "</script><script>marker & text</script>";
  const html = jsonLdScript({ ...fixture, fields: { ...fixture.fields, headline } }, origin);
  assert.equal(html.match(/<\/script>/gu).length, 1);
  assert.equal(JSON.parse(html.slice(html.indexOf(">") + 1, -9)).headline, headline);
});

test("entry preview reports field errors and the theme emits only valid published indexable metadata", () => {
  const row = { status: "draft", meta_json: JSON.stringify({ structured_data: fixture }) };
  const preview = previewEntrySchema(row, origin);
  assert.equal(preview.status, "ready");
  assert.equal(preview.public, false);
  assert.equal(preview.data["@type"], "Article");
  assert.equal(entryJsonLdScript(row, origin), "");
  assert.equal(entryJsonLdScript({ ...row, status: "published" }, origin), jsonLdScript(fixture, origin));
  assert.equal(entryJsonLdScript({ status: "published", meta_json: JSON.stringify({ structured_data: fixture, seo: { noindex: true } }) }, origin), "");
  const bad = { status: "published",
    meta_json: JSON.stringify({ structured_data: { ...fixture, fields: { ...fixture.fields, author: {} } } }) };
  assert.match(previewEntrySchema(bad, origin).error, /^fields\.author\.name:/u);
  assert.equal(entryJsonLdScript(bad, origin), "");
  assert.equal(entryJsonLdScript({ status: "published", meta_json: "{" }, origin), "");
});
