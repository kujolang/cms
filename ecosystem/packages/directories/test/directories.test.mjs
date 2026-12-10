import assert from "node:assert/strict";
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
