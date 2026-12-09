import assert from "node:assert/strict";
import { test } from "node:test";
import { pageEditor } from "../src/pages.mjs";

const document = { schema: "kujo.cms.blocks/v1", blocks: [{ type: "heading", level: 2, text: "New heading" }] };
test("draft saves create CMS revisions, preserve meta and reject stale or unsafe blocks", async () => {
  let entry = { id: 4, title: "Fixture draft", status: "draft", updated_at: "fixed-version",
    meta_json: '{"existing":{"untouched":true}}' };
  let writes = 0;
  const editor = pageEditor(async (path, method, payload) => {
    if (path === "/v1/entries/4") return entry;
    assert.equal(method, "PATCH");
    assert.equal(payload.expected_updated_at, "fixed-version");
    assert.deepEqual(payload.entry.meta.existing, { untouched: true });
    entry = { ...entry, meta_json: JSON.stringify(payload.entry.meta) };
    return { entry, revision: { id: ++writes } };
  });
  const initial = await editor.get(4);
  const invalid = { ...document, blocks: [{ type: "button", label: "Untrusted", href: "javascript:void(0)" }] };
  await assert.rejects(editor.save(4, { revision: initial.revision, document: invalid, layout: "narrow" }), /HTTPS/u);
  const written = await editor.save(4, { revision: initial.revision, document, layout: "narrow" });
  assert.equal(written.revision_id, 1);
  await assert.rejects(editor.save(4, { revision: initial.revision, document, layout: "narrow" }), /changed/u);
  assert.equal((await editor.save(4, { revision: written.revision, document, layout: "narrow" })).saved, false);
  entry.status = "published";
  await assert.rejects(editor.get(4), /CMS draft/u);
});
