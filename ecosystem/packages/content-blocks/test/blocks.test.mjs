import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { renderDocument, schema, validateDocument } from "../src/blocks.mjs";

const doc = (...blocks) => ({ schema, blocks });

test("sample pattern renders semantic, responsive markup", async () => {
  const pattern = JSON.parse(await readFile(new URL("../examples/field-guide.json", import.meta.url), "utf8"));
  const html = renderDocument(pattern);
  assert.match(html, /<h2>Planning the first field visit<\/h2>/);
  assert.match(html, /<th scope="col">Day<\/th>/);
  assert.match(html, /<summary>What if it rains\?<\/summary>/);
  assert.match(html, /href="\/pages\/field-guide"/);
});

test("URLs are limited and text and attributes are escaped", () => {
  const html = renderDocument(doc(
    { type: "text", text: "<strong>Unsafe & raw</strong>" },
    { type: "image", src: "/media/photo.webp", alt: 'A "quoted" caption' },
    { type: "video", src: "/media/story.webm", captions: "https://media.example.test/story.vtt", label: "Story" },
  ));
  assert.match(html, /&lt;strong&gt;Unsafe &amp; raw/);
  assert.match(html, /alt="A &quot;quoted&quot; caption"/);
  assert.match(html, /<video controls crossorigin="anonymous"/);
  assert.match(html, /<track kind="captions".*src="https:\/\/media\.example\.test\/story\.vtt"/);
  for (const href of ["javascript:void(0)", "data:text/plain,x", "//example.test", "https://user@example.test", "/\\example.test"]) {
    assert.throws(() => renderDocument(doc({ type: "button", href, label: "Button" })), /URL/);
  }
});

test("unknown fields, missing captions, malformed tables and excess nesting fail validation", () => {
  assert.throws(() => validateDocument(doc({ type: "text", text: "One", rawHtml: "ignored?" })));
  assert.throws(() => validateDocument(doc({ type: "video", src: "/video.mp4", label: "Episode" })));
  assert.throws(() => validateDocument(doc({ type: "table", caption: "A", headers: ["A"], rows: [["A", "B"]] })));
  let blocks = [{ type: "text", text: "Leaf" }];
  for (let index = 0; index < 4; index += 1) blocks = [{ type: "columns", columns: [blocks, []] }];
  assert.throws(() => validateDocument({ schema, blocks }), /nested/);
});

test("table row headers expose accessible relationships and keep existing data tables unchanged", () => {
  const table = { type: "table", caption: "Office hours", headers: ["Day", "Hours"], rows: [["Mon & Tue", "9–5"]] };
  assert.match(renderDocument(doc(table)), /<td>Mon &amp; Tue<\/td>/u);
  assert.match(renderDocument(doc({ ...table, row_headers: true })), /<th scope="row">Mon &amp; Tue<\/th><td>9–5<\/td>/u);
  assert.throws(() => renderDocument(doc({ ...table, row_headers: true, rows: [["", "9–5"]] })), /expected text/u);
  assert.throws(() => renderDocument(doc({ ...table, row_headers: "true" })), /expected a boolean/u);
});
