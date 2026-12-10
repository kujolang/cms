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

function draftFixture(overrides = {}) {
  let row = { id: 9, title: "Draft", status: "draft", updated_at: "same-clock-tick", body: "Prose", ...overrides };
  const writes = [];
  const editor = pageEditor(async (path, method, data) => {
    if (!method) return row;
    writes.push(data);
    row = { ...row, meta_json: JSON.stringify(data.entry.meta) };
    return { entry: row, revision: { id: writes.length } };
  });
  return { editor, writes, change: patch => { row = { ...row, ...patch }; } };
}

test("same-timestamp prose edits invalidate the opened draft token", async () => {
  const f = draftFixture();
  const opened = await f.editor.get(9);
  f.change({ body: "Edited elsewhere" });
  await assert.rejects(f.editor.save(9, { revision: opened.revision, document, layout: "wide" }), { status: 409 });
  assert.equal(f.writes.length, 0);
});

test("write supplies the native content guard so changing state after validation can reject the commit", async () => {
  const row = { id: 9, title: "Draft", status: "draft", updated_at: "same", body: "Current" };
  const editor = pageEditor(async (path, method, payload) => {
    if (!method) return row;
    assert.match(payload.expected_entry_sha256, /^[a-f0-9]{64}$/u);
    assert.equal(payload.expected_updated_at, "same");
    throw Object.assign(new Error("Native guard raced"), { status: 409 });
  });
  const opened = await editor.get(9);
  await assert.rejects(editor.save(9, { revision: opened.revision, document, layout: "wide" }), /raced/u);
});

test("JSON member order does not create a new composition revision", async () => {
  const f = draftFixture({ meta_json: JSON.stringify({ blocks: document }) });
  const opened = await f.editor.get(9);
  const reordered = { blocks: [{ text: "New heading", type: "heading", level: 2 }], schema: document.schema };
  assert.equal((await f.editor.save(9, { revision: opened.revision, document: reordered, layout: "standard" })).saved, false);
  assert.equal(f.writes.length, 0);
});

test("composition maintains sibling page-builder settings when editing layout", async () => {
  const f = draftFixture({ meta_json: '{"page_builder":{"layout":"wide","future_setting":{"keep":true}}}' });
  const opened = await f.editor.get(9);
  assert.equal((await f.editor.save(9, { revision: opened.revision, document, layout: "narrow" })).layout, "narrow");
  assert.deepEqual(f.writes[0].entry.meta.page_builder, { layout: "narrow", future_setting: { keep: true } });
});

test("malformed root metadata yields a repair conflict without overwriting it", async () => {
  for (const meta_json of ["{truncated", "[]", "null"]) {
    const f = draftFixture({ meta_json });
    await assert.rejects(f.editor.get(9), { status: 409 });
    await assert.rejects(f.editor.save(9, { revision: "wrong", document, layout: "wide" }), { status: 409 });
    assert.equal(f.writes.length, 0);
  }
});
