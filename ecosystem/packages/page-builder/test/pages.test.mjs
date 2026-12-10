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

test("an existing malformed block draft opens for explicit repair and preserves prose and metadata", async () => {
  let entry = { id: 4, title: "Fixture draft", body: "Existing prose", status: "draft", updated_at: "fixed",
    meta_json: '{"blocks":{"schema":"legacy","blocks":[]},"flags":{"keep":true}}' };
  const original = entry.meta_json;
  let writes = 0;
  const editor = pageEditor(async (path, method, payload) => {
    if (!method) return entry;
    assert.deepEqual(payload.entry.meta.flags, { keep: true });
    entry = { ...entry, meta_json: JSON.stringify(payload.entry.meta) };
    return { entry, revision: { id: ++writes } };
  });
  const opened = await editor.get(4);
  assert.equal(opened.repair_required, true);
  assert.deepEqual(opened.document.blocks, []);
  assert.equal(entry.meta_json, original);
  assert.equal(writes, 0);
  const replacement = await editor.save(4, { revision: opened.revision, document: opened.document, layout: "standard" });
  assert.equal(replacement.saved, true);
  assert.equal(replacement.repair_required, undefined);
  assert.equal(entry.body, "Existing prose");
  await assert.rejects(editor.save(4, { revision: opened.revision, document, layout: "standard" }), { status: 409 });
});
