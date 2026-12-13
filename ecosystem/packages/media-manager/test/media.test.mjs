import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { openCollections } from "../src/collections.mjs";
import { actualDigest, buildUsageMatcher, entryUsage, managedMedia } from "../src/media.mjs";

const key = "a".repeat(32) + ".png";
const url = "/media/" + key;
const row = { id: 7, storage_path: url, size_bytes: 3, meta_json: JSON.stringify({ object_key: key, storage_adapter: "filesystem", sha256: "untrusted" }) };

test("checks actual CMS bytes and rejects malformed, external and oversized files", () => {
  const source = managedMedia(row);
  const file = { object_key: key, size_bytes: 3, data_base64: "YWJj" };
  assert.equal(actualDigest(file, source), createHash("sha256").update("abc").digest("hex"));
  assert.throws(() => actualDigest({ ...file, data_base64: "YWJ_" }, source), { status: 422 });
  assert.throws(() => actualDigest({ ...file, object_key: "wrong.png" }, source), { status: 422 });
  assert.equal(managedMedia({ ...row, meta_json: JSON.stringify({ object_key: key, storage_adapter: "external" }) }), null);
  assert.equal(managedMedia({ ...row, size_bytes: 9 * 1024 * 1024 }), null);
});

test("reports supported references without treating arbitrary data as media usage", () => {
  const matcher = buildUsageMatcher(row, "https://cms.example.test", "https://api.example.test");
  const fields = { image: { type: "media" }, amount: { type: "integer" }, gallery: { type: "repeater", fields: { photo: { type: "media" } } } };
  const entry = { body: "![Cover](" + url + "?v=2) <img src='https://api.example.test/v1/media/files/" + key + "'>",
    meta_json: JSON.stringify({ cover_image: url, cover_media_id: 7, seo: { og_image_url: url },
      image_url: "https://other.example.test" + url, custom_fields: { image: 7, amount: 7, gallery: [{ photo: 7 }] },
      blocks: { schema: "kujo.cms.blocks/v1", blocks: [{ type: "image", src: url }] }, unrelated: 7 }),
  };
  assert.deepEqual(entryUsage(entry, { custom_fields: { schema: "kujo.cms.custom-fields/v1", fields } }, matcher), {
    matches: ["body", "meta.cover_image", "meta.cover_media_id", "meta.seo.og_image_url", "meta.blocks.blocks[0].src",
      "meta.custom_fields.image", "meta.custom_fields.gallery[0].photo"], truncated: false,
  });
  assert.deepEqual(entryUsage({ body: "Bare " + url, meta_json: JSON.stringify({ cover_media_id: "7", unrelated: 7 }) }, {}, matcher),
    { matches: [], truncated: false });
  assert.equal(entryUsage({ body: "a".repeat(256 * 1024 + 1) }, {}, matcher).truncated, true);
});

test("keeps ordered collections private and rejects conflicting edits", () => {
  const store = openCollections({ path: ":memory:", now: () => 5 });
  const owner = { id: 1, permissions: ["cms.write"] };
  const other = { id: 2, permissions: ["cms.write"] };
  const admin = { id: 3, permissions: ["*"] };
  const input = { key: "images", name: "Images", media_ids: [7, 4], expected_version: 0 };
  try {
    assert.deepEqual(store.set(owner, input), { key: "images", name: "Images", media_ids: [7, 4], version: 1, updated_at: 5 });
    assert.deepEqual(store.list(other), []);
    assert.throws(() => store.set(other, input), { status: 404 });
    assert.throws(() => store.set(owner, input), { status: 409 });
    assert.deepEqual(store.set(admin, { ...input, media_ids: [4], expected_version: 1 }).media_ids, [4]);
    assert.equal(store.list(owner)[0].version, 2);
  } finally { store.close(); }
});

test("collection detail, rename, no-op, filtering and versioned removal preserve ownership and media references", () => {
  const owner = { id: 1, permissions: ["media.manage"] };
  const outsider = { id: 2, permissions: ["media.manage"] };
  const store = openCollections({ path: ":memory:", now: () => 50 });
  try {
    const input = { key: "a", name: "First", media_ids: [8, 9], expected_version: 0 };
    const first = store.set(owner, input);
    store.set(owner, { ...input, key: "b", media_ids: [9] });
    assert.deepEqual(store.get(owner, "a"), first);
    assert.throws(() => store.get(outsider, "a"), { status: 404 });
    const renamed = store.rename(owner, "a", "New name", 1);
    assert.equal(renamed.version, 2);
    assert.deepEqual(renamed.media_ids, [8, 9]);
    assert.deepEqual(store.set(owner, { ...input, name: "New name", expected_version: 2 }), renamed);
    assert.deepEqual(store.list(owner, 0, { mediaId: 8 }).map(row => row.key), ["a"]);
    assert.deepEqual(store.list(owner, 1, { limit: 1, mediaId: 9 }).map(row => row.key), ["b"]);
    assert.deepEqual(store.list(outsider, 0, { mediaId: 9 }), []);
    assert.throws(() => store.remove(owner, "a", 1), { status: 409 });
    assert.throws(() => store.remove(outsider, "a", 2), { status: 404 });
    assert.deepEqual(store.remove(owner, "a", 2), { key: "a", removed: true });
    assert.throws(() => store.set(owner, input), /key is retired/u);
    assert.deepEqual(store.get(owner, "b").media_ids, [9]);
  } finally { store.close(); }
});

test("reports linked block assets including captions nested inside a layout", () => {
  const matcher = buildUsageMatcher(row, "https://cms.example.test", "https://api.example.test");
  const captions = "/assets/captions-en.vtt";
  const captionMatch = buildUsageMatcher({ id: 8, storage_path: captions }, "https://cms.example.test", "https://api.example.test");
  const blocks = [
    { type: "button", href: url },
    { type: "feature", action: { href: url } },
    { type: "quotation", cite: url },
    { type: "columns", columns: [[{ type: "video", captions }]] },
    { type: "text", href: url, cite: url, captions: url, action: { href: url } },
  ];
  const entry = { meta_json: JSON.stringify({ blocks: { schema: "kujo.cms.blocks/v1", blocks } }) };
  assert.deepEqual(entryUsage(entry, {}, matcher), {
    matches: [
      "meta.blocks.blocks[0].href",
      "meta.blocks.blocks[1].action.href",
      "meta.blocks.blocks[2].cite",
    ],
    truncated: false,
  });
  assert.deepEqual(entryUsage(entry, {}, captionMatch), {
    matches: ["meta.blocks.blocks[3].columns[0][0].captions"], truncated: false,
  });
});

test("reports assets at the deepest valid accordion nesting", () => {
  const matcher = buildUsageMatcher(row, "https://cms.example.test", "https://api.example.test");
  let blocks = [{ type: "gallery", images: [{ src: url, alt: "Sample image" }] }];
  for (let level = 1; level <= 3; level += 1) {
    blocks = [{ type: "accordion", items: [{ label: "Section " + level, blocks }] }];
  }
  const entry = { meta_json: JSON.stringify({ blocks: { schema: "kujo.cms.blocks/v1", blocks } }) };
  assert.deepEqual(entryUsage(entry, {}, matcher), {
    matches: ["meta.blocks.blocks[0]" + ".items[0].blocks[0]".repeat(3) + ".images[0].src"],
    truncated: false,
  });
});
