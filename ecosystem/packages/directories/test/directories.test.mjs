import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import { directoryModel, draftListing, searchListings } from "../src/index.mjs";
import configuration from "../examples/properties.json" with { type: "json" };

const input = { title: "Brick Walkup", slug: "brick-walkup", description: "At the north market", fields: { bedrooms: 2, location: "Halcyon" }, term_ids: [17] };
test("validates supported listing types, custom values and draft-only submission", () => {
  const model = directoryModel(configuration);
  assert.deepEqual(model.supports.custom_fields.fields.bedrooms, { type: "number", label: "Bedrooms", required: true, min: 0, max: 30 });
  assert.equal(draftListing(configuration, input).status, "draft");
  assert.deepEqual(draftListing(configuration, input).meta.custom_fields, input.fields);
  assert.throws(() => draftListing(configuration, { ...input, status: "published" }), /submission/u);
  assert.throws(() => draftListing(configuration, { ...input, fields: { ...input.fields, bedrooms: 2.1 } }), /bedrooms/u);
});
test("searches published rows only and applies taxonomy and field filters", () => {
  const submitted = draftListing(configuration, input);
  const raw = { ...submitted, meta_json: JSON.stringify(submitted.meta), terms: [{ id: 17, name: "Brick" }] };
  const entries = [raw, { ...raw, status: "published" }, { ...raw, status: "published", slug: "legacy", meta_json: "{}" }];
  const result = searchListings(entries, configuration, { query: "halcyon", term: 17, field: "bedrooms", value: 2 });
  assert.equal(result.total, 1);
  assert.equal(result.items[0].slug, input.slug);
  assert.deepEqual(searchListings(entries, configuration, { field: "bedrooms", value: 3 }).items, []);
});

test("alphabetical directory pages use stable slug tie-breaking and keep drafts out", () => {
  const record = { ...draftListing(configuration, input), status: "published" };
  const listing = (title, slug, status = "published") => ({ ...record, title, slug, status, meta_json: JSON.stringify(record.meta) });
  const entries = [listing("Mariner", "mariner"), listing("anker", "zee"), listing("Anker", "aa"), listing("Aardvark", "secret", "draft")];
  const first = searchListings(entries, configuration, { sort: "title", limit: 1 });
  const next = searchListings(entries, configuration, { sort: "title", offset: first.next_offset, limit: 2 });
  assert.deepEqual(first.items.map(row => row.slug), ["aa"]);
  assert.deepEqual(next.items.map(row => row.slug), ["zee", "mariner"]);
  assert.equal(next.next_offset, null);
  assert.equal(searchListings(entries, configuration).items[0].slug, "mariner");
  assert.throws(() => searchListings(entries, configuration, { sort: "arbitrary" }), /query/u);
});

test("directory facets combine taxonomy, exact typed fields, numeric ranges and numeric sort", () => {
  const rows = [["Cafe loft", "cafe-loft", 2, "Halcyon", [17,18]], ["Café house", "cafe-house", 5, "Halcyon", [17]],
    ["Café corner", "cafe-corner", 1, "Other", [17,18]]].map(([title,slug,bedrooms,location,terms]) => {
    const draft = draftListing(configuration,{ ...input,title,slug,fields:{ bedrooms,location } });
    return { ...draft,status:"published",meta_json:JSON.stringify(draft.meta), terms:terms.map(id => ({ id, name:"Area" })) };
  });
  assert.equal(searchListings(rows,configuration,{ query:"cafe" }).total,3);
  assert.deepEqual(searchListings(rows,configuration,{ terms:[17,18] }).items.map(row=>row.slug),["cafe-loft","cafe-corner"]);
  assert.deepEqual(searchListings(rows,configuration,{ filters:{ location:"Halcyon", bedrooms:5 } }).items.map(row=>row.slug),["cafe-house"]);
  assert.deepEqual(searchListings(rows,configuration,{ ranges:{ bedrooms:{ min:2,max:3 } } }).items.map(row=>row.slug),["cafe-loft"]);
  assert.deepEqual(searchListings(rows,configuration,{ sort:"field",sort_field:"bedrooms",descending:true }).items.map(row=>row.slug),
    ["cafe-house","cafe-loft","cafe-corner"]);
  assert.throws(()=>searchListings(rows,configuration,{ ranges:{ location:{ min:2 } } }),/facets/u);
});


test("directory CLI refuses a page that repeats a CMS entry", async t => {
  const server = createServer((request, response) => {
    const offset = Number(new URL(request.url, "http://fixture").searchParams.get("offset"));
    const items = offset === 0 ? Array.from({ length: 50 }, (_, index) => ({ id: index + 1 })) : [{ id: 50 }];
    response.end(JSON.stringify({ ok: true, data: { items, total: 51 } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const source = fileURLToPath(new URL("../examples/properties.json", import.meta.url));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(promisify(execFile)(process.execPath, [cli, "search", origin, source], { timeout: 5000 }),
    /invalid or duplicate entries/u);
});

test("literal search preserves non-Latin marks without losing Latin accent tolerance", () => {
  const record = { ...draftListing(configuration, input), status: "published" };
  const rows = [
    { ...record, title: "किरण Café", slug: "one", meta_json: JSON.stringify(record.meta) },
    { ...record, title: "कुरण Cafè", slug: "two", meta_json: JSON.stringify(record.meta) },
  ];
  assert.deepEqual(searchListings(rows, configuration, { query: "किरण cafe" }).items.map(item => item.slug), ["one"]);
  assert.deepEqual(searchListings(rows, configuration, { query: "cafe" }).items.map(item => item.slug), ["one", "two"]);
  assert.throws(() => draftListing(configuration, { ...input, term_ids: Array(1) }), /terms/u);
});

test("derived excerpts keep their code-unit bounds without splitting Unicode characters", () => {
  const draft = draftListing(configuration, { ...input, description: "a".repeat(219) + "🧭 trail" });
  assert.equal(draft.excerpt, "a".repeat(219));
  const raw = { ...draft, status: "published", excerpt: "b".repeat(499) + "🧭 trail", meta_json: JSON.stringify(draft.meta) };
  assert.equal(searchListings([raw], configuration).items[0].excerpt, "b".repeat(499));
});
