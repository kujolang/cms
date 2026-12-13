import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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

test("FAQ schema produces bounded typed Question and Answer items", () => {
  const example = { type: "FAQPage", fields: { mainEntity: [{ name: "When?", acceptedAnswer: { text: "At noon." } }] } };
  assert.deepEqual(structuredData(example, origin).mainEntity[0], {
    "@type": "Question", name: "When?", acceptedAnswer: { "@type": "Answer", text: "At noon." },
  });
  assert.throws(() => structuredData({ type: "FAQPage", fields: { mainEntity: [] } }, origin), /mainEntity/u);
});

test("breadcrumb order is explicit and linked items stay on the public site", () => {
  const fields = { itemListElement: [{ name: "Home", item: "/" }, { name: "News", item: "/news" }] };
  const result = structuredData({ type: "BreadcrumbList", fields }, origin);
  assert.deepEqual(result.itemListElement.map(row => [row.position, row.item]), [[1, origin + "/"], [2, origin + "/news"]]);
  assert.throws(() => structuredData({ type: "BreadcrumbList", fields: { itemListElement: [{ name: "Away", item: "https://away.test" }] } }, origin), /same-site/u);
});

test("articles and courses emit canonical language tags", () => {
  assert.equal(structuredData({ ...fixture, fields: { ...fixture.fields, inLanguage: "FR-ca" } }, origin).inLanguage, "fr-CA");
  assert.throws(() => structuredData({ ...fixture, fields: { ...fixture.fields, inLanguage: "French Canadian" } }, origin), /inLanguage/u);
});

test("event status emits an approved Schema.org enum", () => {
  const fields = { name: "Workshop", startDate: "2026-09-09", location: { name: "Library", address }, eventStatus: "EventPostponed" };
  assert.equal(structuredData({ type: "Event", fields }, origin).eventStatus, "https://schema.org/EventPostponed");
  assert.throws(() => structuredData({ type: "Event", fields: { ...fields, eventStatus: "Unverified" } }, origin), /eventStatus/u);
});

test("business hours accept distinct weekdays and overnight intervals", () => {
  const opening = { dayOfWeek: ["Friday", "Saturday"], opens: "21:30", closes: "02:00" };
  const data = fields => structuredData({ type: "LocalBusiness", fields: { ...org, address, openingHoursSpecification: [fields] } }, origin);
  assert.deepEqual(data(opening).openingHoursSpecification[0], { "@type": "OpeningHoursSpecification",
    dayOfWeek: ["https://schema.org/Friday", "https://schema.org/Saturday"], opens: "21:30", closes: "02:00" });
  assert.throws(() => data({ ...opening, dayOfWeek: ["Friday", "Friday"] }), /dayOfWeek/u);
  assert.throws(() => data({ ...opening, closes: "24:00" }), /closes/u);
  assert.throws(() => data({ ...opening, dayOfWeek: Array(1) }), /dayOfWeek/u);
});

test("URL parser failures retain the affected field in entry preview", () => {
  const value = { ...fixture, fields: { ...fixture.fields, author: { name: "Author", url: "https://[" } } };
  const row = { status: "published", meta_json: JSON.stringify({ structured_data: value }) };
  assert.match(previewEntrySchema(row, origin).error, /^fields\.author\.url:/u);
  assert.throws(() => structuredData(fixture, "malformed origin"), /^TypeError: siteOrigin:/u);
});

test("entry preview CLI rejects non-file input", () => {
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const directory = fileURLToPath(new URL("../examples/", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [cli, "preview-entry", directory, origin], { timeout: 3000, stdio: ["ignore", "pipe", "pipe"] }),
    /regular file/u);
});

test("structured data rejects sparse arrays through the JavaScript interface", () => {
  const breadcrumb = { type: "BreadcrumbList", fields: { itemListElement: Array(1) } };
  assert.throws(() => structuredData(breadcrumb, "https://site.example"), /itemListElement\[0\]/u);
});

test("structured data accepts ordinary records and rejects class instances at the affected field", () => {
  const author = Object.assign(Object.create(null), { name: "Author" });
  assert.equal(structuredData({ ...fixture, fields: { ...fixture.fields, author } }, origin).author.name, "Author");
  class Author { name = "Author"; }
  assert.throws(() => structuredData({ ...fixture, fields: { ...fixture.fields, author: new Author() } }, origin),
    /^TypeError: fields\.author:/u);
});
