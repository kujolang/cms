import assert from "node:assert/strict";
import { test } from "node:test";
import { createModelEditor, parseModel } from "../src/models.mjs";

const portable = {
  schema: "kujo.cms.content-model/v1", type_key: "review", label: "Reviews", singular_label: "Review",
  description: "Field reports.", taxonomies: ["category"], fields: { score: { type: "number", min: 0 } },
};

test("rejects undocumented or invalid fields in a portable model", () => {
  assert.throws(() => parseModel({ ...portable, taxonomies: Array(1) }), /Invalid/u);
  assert.deepEqual(parseModel(portable), portable);
  assert.throws(() => parseModel({ ...portable, file: "/private" }), /Invalid portable/u);
  assert.throws(() => parseModel({ ...portable, fields: { score: { type: "number", min: "0" } } }), /numeric bounds/u);
});

test("model changes preserve other supports and block incompatible migration", async () => {
  const entries = [{ id: 7, meta_json: '{"custom_fields":{"score":3}}' }];
  let row = { id: 4, type_key: "review", label: "Reviews", singular_label: "Review", description: "",
    supports_json: '{"other":{"keep":true},"custom_fields":{"schema":"kujo.cms.custom-fields/v1","fields":{"score":{"type":"number"}}}}',
  };
  let writes = 0;
  const listing = items => ({ items, total: items.length });
  const editor = createModelEditor(async (path, options) => {
    if (path.startsWith("/v1/taxonomies?")) return listing([{ taxonomy_key: "category" }]);
    if (path.startsWith("/v1/entries?")) return listing(entries);
    if (path.startsWith("/v1/content-types?")) return listing([row]);
    assert.equal(path, "/v1/content-types/4");
    assert.equal(options.method, "PATCH");
    assert.deepEqual(options.payload.supports.other, { keep: true });
    row = { ...row, ...options.payload, supports_json: JSON.stringify(options.payload.supports) };
    writes++;
    return row;
  });
  const conflict = { ...portable, fields: { score: { type: "text" } } };
  const bad = await editor.preview(conflict);
  assert.equal(bad.conflicts[0].entry_id, 7);
  await assert.rejects(editor.apply(conflict, bad.token), /reported conflicts/u);
  const preview = await editor.preview(portable);
  assert.equal(preview.checked, 1);
  assert.equal(writes, 0);
  await assert.rejects(editor.apply({ ...portable, label: "Different" }, preview.token), /preview changed/u);
  assert.equal((await editor.apply(portable, preview.token)).applied, true);
  assert.deepEqual(await editor.list(), [portable]);
  assert.equal(writes, 1);
});

test("a shifting inventory cannot produce a partial model migration preview", async () => {
  const row = { id: 4, type_key: "review", label: "Reviews", singular_label: "Review", description: "", supports_json: "{}" };
  const complete = Array.from({ length: 50 }, (_, index) => ({ id: index + 1, meta_json: "{}" }));
  for (const second of [{ items: [], total: 51 }, { items: [{ id: 50 }], total: 51 }, { items: [], total: 50 }]) {
    const editor = createModelEditor(async path => {
      if (path.startsWith("/v1/content-types?")) return { items: [row], total: 1 };
      if (path.startsWith("/v1/taxonomies?")) return { items: [{ taxonomy_key: "category" }], total: 1 };
      return path.endsWith("offset=0") ? { items: complete, total: 51 } : second;
    });
    await assert.rejects(editor.preview(portable), /changed during review/u);
  }
});

function reviewFixture({ entries = [], supports = {} } = {}) {
  const row = { id: 4, type_key: portable.type_key, label: portable.label, singular_label: portable.singular_label,
    description: "", supports_json: JSON.stringify(supports) };
  const cms = async path => {
    const items = path.startsWith("/v1/content-types") ? [row] : path.includes("/terms?")
      ? [{ id: 14 }] : path.startsWith("/v1/taxonomies") ? [{ id: 20, taxonomy_key: "category" }] : entries;
    return { items, total: items.length };
  };
  return createModelEditor(cms);
}

test("model preview reports added, removed and changed fields", async () => {
  const editor = reviewFixture({ supports: { custom_fields: { fields: { old: { type: "text" }, score: { type: "number" } } } } });
  const preview = await editor.preview({ ...portable, fields: { ...portable.fields, day: { type: "date" } } });
  assert.deepEqual(preview.fieldChanges, { added: ["day"], removed: ["old"], modified: ["score"] });
});

test("example validation produces normalized values and paths without CMS reads", () => {
  const editor = createModelEditor(() => assert.fail("sample must not access CMS"));
  const model = { ...portable, fields: { author: { type: "text", trim: true, required: true } } };
  assert.deepEqual(editor.sample({ model, values: { author: " Morgan " } }), { valid: true, values: { author: "Morgan" }, references: [] });
  assert.equal(editor.sample({ model, values: {} }).path, "values.author");
});

test("removed taxonomy links are split by publication status", async () => {
  const entries = ["published", "draft", "archived"].map((status, index) => ({ id: index + 1, status, terms: [{ id: index === 2 ? 9 : 14 }] }));
  const editor = reviewFixture({ entries, supports: { content_models: { taxonomies: ["category"] } } });
  const { taxonomyChanges } = await editor.preview({ ...portable, taxonomies: [] });
  assert.deepEqual(taxonomyChanges.removed, [{ key: "category", linked_entries: 2 }]);
  assert.deepEqual(taxonomyChanges.linked_by_status.category, { published: 1, draft: 1, other: 0 });
});

test("an unknown saved schema is rejected before preview", async () => {
  const editor = reviewFixture({ supports: { custom_fields: { schema: "future/v2", fields: { score: { type: "number" } } } } });
  await assert.rejects(editor.preview(portable), /version-aware editor/u);
});

test("removing all field descriptors still blocks corrupt primitive field values", async () => {
  const entries = [{ id: 10, status: "draft", meta_json: '{"custom_fields":17}' }];
  const result = await reviewFixture({ entries }).preview({ ...portable, fields: {} });
  assert.deepEqual(result.conflicts, [{ entry_id: 10, status: "draft", path: "values", reason: "values: expected an object" }]);
});
