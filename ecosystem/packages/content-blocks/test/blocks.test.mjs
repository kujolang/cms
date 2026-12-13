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

test("renders semantic ordered and unordered lists and escapes their items", () => {
  assert.equal(renderDocument(doc({ type: "list", ordered: true, items: ["First & next"] })), "<ol><li>First &amp; next</li></ol>");
  assert.equal(renderDocument(doc({ type: "list", ordered: false, items: ["Step"] })), "<ul><li>Step</li></ul>");
  assert.throws(() => renderDocument(doc({ type: "list", ordered: "yes", items: ["Step"] })), /ordered/u);
});

test("validates image dimensions together and reserves layout on render", () => {
  const image = { type: "image", src: "/photo.webp", alt: "Harbor" };
  assert.match(renderDocument(doc({ ...image, width: 640, height: 360 })), /width="640" height="360"/u);
  assert.throws(() => validateDocument(doc({ ...image, width: 640 })), /height/u);
});

test("video can label non-English captions without changing existing English defaults", () => {
  const video = { type: "video", src: "/clip.mp4", label: "Film", captions: "/captions.vtt" };
  assert.match(renderDocument(doc(video)), /srclang="en" label="English"/u);
  assert.match(renderDocument(doc({ ...video, caption_language: "fr-CA", caption_label: "Français & Québec" })), /srclang="fr-CA" label="Français &amp; Québec"/u);
  assert.throws(() => validateDocument(doc({ ...video, caption_language: "fr !", caption_label: "French" })), /caption_language/u);
});

test("quotation can carry a validated citation URL", () => {
  const quote = { type: "quotation", text: "A short quote", cite: "/transcript?a=1&b=2" };
  assert.match(renderDocument(doc(quote)), /blockquote cite="\/transcript\?a=1&amp;b=2"/u);
  assert.throws(() => validateDocument(doc({ ...quote, cite: "//outside.example" })), /unsafe URL/u);
});

test("feature headings honor an authored level beside plain section headings", () => {
  const feature = { type: "feature", title: "Nested feature", text: "Description", heading_level: 4 };
  assert.match(renderDocument(doc(feature)), /<h4>Nested feature<\/h4>/u);
  assert.throws(() => validateDocument(doc({ ...feature, heading_level: 1 })), /heading_level/u);
});

test("sparse list items cannot serialize as null or vanish from rendering", () => {
  assert.throws(() => renderDocument(doc({ type: "list", ordered: false, items: Array(1) })),
    /items\[0\]: array item is missing/u);
});

test("page and block design use bounded style classes and retain nested semantics", () => {
  const text = { type: "text", text: "Open <Studio>", style: { surface: "accent", alignment: "center", padding: "spacious" } };
  const input = { ...doc({ type: "columns", columns: [[text], []] }), appearance: { palette: "forest", rhythm: "compact" } };
  const html = renderDocument(input);
  assert.match(html, /^<div class="kujo-designed-page kujo-page-palette-forest kujo-page-rhythm-compact">/u);
  assert.match(html, /kujo-block-surface-accent kujo-block-alignment-center kujo-block-padding-spacious"><p>Open &lt;Studio&gt;/u);
  assert.throws(() => renderDocument({ ...input, appearance: { palette: 'ink" style="color:red' } }), /appearance\.palette/u);
  assert.throws(() => renderDocument(doc({ ...text, style: { padding: "100px" } })), /style\.padding/u);
  assert.throws(() => renderDocument(doc({ ...text, style: { css: "color:red" } })), /unsupported fields/u);
  assert.equal(renderDocument(doc({ type: "text", text: "Existing" })), "<p>Existing</p>");
});

test("design records retain their shape after serializing", () => {
  const style = Object.assign(Object.create(null), { surface: "accent" });
  const draft = doc({ type: "text", text: "An ordinary block", style });
  assert.equal(renderDocument(draft), renderDocument(JSON.parse(JSON.stringify(draft))));
  for (const value of [new Date(0), new Map()]) {
    assert.throws(() => validateDocument({ ...draft, appearance: value }), /document.appearance/u);
    assert.throws(() => validateDocument(doc({ ...draft.blocks[0], style: value })), /style/u);
  }
});
