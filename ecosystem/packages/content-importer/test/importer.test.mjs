import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ImportError, parseImport, workflow } from "../src/import.mjs";

const article = { type: "article", title: "Fixture article", slug: "fixture-article", body: "Imported content.", excerpt: "" };
const document = { schema: "kujo.cms.draft-import/v1", entries: [article] };
test("normalizes quoted CSV and markdown, maps columns and rejects XML entity declarations", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-import-unit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const normalizer = fileURLToPath(new URL("../scripts/normalize.py", import.meta.url));
  const normalize = (format, ...mapping) => parseImport(JSON.parse(execFileSync("python3", [normalizer, format, source, ...mapping])));
  await writeFile(source, 'headline,body\r\n"Fixture, article","Line one\nLine two"\r\n');
  const csv = normalize("csv", "--map", "title=headline");
  assert.equal(csv[0].title, "Fixture, article");
  assert.equal(csv[0].status, "draft");
  await writeFile(source, "---\ntitle: A fixture\n---\n# Heading\n");
  assert.equal(normalize("markdown")[0].body, "# Heading\n");
  await writeFile(source, '<!DOCTYPE entries [<!ENTITY invalid "blocked">]><entries/>');
  assert.throws(() => normalize("xml"), /declarations are disabled/u);
});

test("WordPress WXR keeps the namespaced body and excerpt separate", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-wxr-unit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "wordpress.xml");
  const normalizer = fileURLToPath(new URL("../scripts/normalize.py", import.meta.url));
  await writeFile(source, `<rss xmlns:wp="http://wordpress.org/export/1.2/"
    xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
    <channel>
      <item><title>Fixture post</title><description></description><content:encoded><![CDATA[<p>Complete body.</p>]]></content:encoded>
        <excerpt:encoded>Short excerpt.</excerpt:encoded><wp:post_name>fixture-post</wp:post_name><wp:post_type>post</wp:post_type></item>
      <item><title>Fixture page</title><content:encoded>Page body.</content:encoded><excerpt:encoded></excerpt:encoded>
        <wp:post_name>fixture-page</wp:post_name><wp:post_type>page</wp:post_type></item>
    </channel></rss>`);
  const items = parseImport(JSON.parse(execFileSync("python3", [normalizer, "wordpress", source])));
  assert.deepEqual(items.map(({ content_type_key, body, excerpt }) => [content_type_key, body, excerpt]),
    [["article", "<p>Complete body.</p>", "Short excerpt."], ["page", "Page body.", ""]]);
});

test("dry run writes nothing, commits exact drafts once and preserves edits", async () => {
  const entries = new Map();
  const imported = workflow(async (path, body) => {
    if (path.startsWith("/v1/content-types")) return { items: [{ type_key: "article" }] };
    if (path.includes("/by-slug/")) return entries.get(path.split("/").at(-1));
    const next = { ...body, id: entries.size + 1, meta_json: JSON.stringify(body.meta) };
    entries.set(body.slug, next);
    return next;
  });
  for (const invalid of ["fixture--article", "fixture__article"]) {
    await assert.rejects(imported.preview({ ...document, entries: [article, { ...article, slug: invalid }] }));
  }
  assert.equal(entries.size, 0);
  const preview = await imported.preview(document);
  assert.equal(preview.operations[0].operation, "create");
  assert.equal(entries.size, 0);
  assert.equal((await imported.apply(document, preview.plan)).receipts[0].operation, "create");
  assert.equal((await imported.preview(document)).operations[0].edited, undefined);
  entries.get(article.slug).body = "An editor's revision.";
  assert.equal((await imported.preview(document)).operations[0].edited, true);
  const reused = (await imported.apply(document, preview.plan)).receipts[0];
  assert.equal(reused.operation, "reused");
  assert.equal(reused.edited, true);
  assert.equal(entries.get(article.slug).body, "An editor's revision.");
  entries.get(article.slug).status = "published";
  await assert.rejects(imported.apply(document, preview.plan), /conflicting/u);
});

test("a conflicting create keeps receipts for committed drafts and safely reuses them after review", async () => {
  const entries = new Map();
  const second = { ...article, slug: "concurrent-draft" };
  let race = true;
  const imported = workflow(async (path, body) => {
    if (path.startsWith("/v1/content-types")) return { items: [{ type_key: "article" }] };
    if (path.includes("/by-slug/")) return entries.get(path.split("/").at(-1));
    const next = { ...body, id: entries.size + 1, meta_json: JSON.stringify(body.meta) };
    if (race && body.slug === second.slug) {
      entries.set(body.slug, { id: 99, status: "draft", meta_json: "{legacy" });
      throw new ImportError(409, "Slug is already taken");
    }
    entries.set(body.slug, next);
    return next;
  });
  const batch = { ...document, entries: [article, second] };
  const { plan } = await imported.preview(batch);
  const partial = await imported.apply(batch, plan);
  assert.equal(partial.applied, false);
  assert.deepEqual(partial.receipts.map(row => [row.slug, row.id]), [[article.slug, 1]]);
  assert.deepEqual([partial.blocker.operation, partial.blocker.id], ["conflict", 99]);
  assert.equal((await imported.preview(batch)).operations[1].operation, "conflict");
  entries.delete(second.slug);
  race = false;
  assert.deepEqual((await imported.apply(batch, plan)).receipts.map(row => [row.operation, row.id]), [["reused", 1], ["create", 2]]);
});

test("local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types", async t => {
  const directory = await mkdtemp(join(tmpdir(), "kujo-import-depth-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "input");
  const cli = fileURLToPath(new URL("../scripts/normalize.py", import.meta.url));
  if (process.platform !== "win32") {
    assert.throws(() => execFileSync("python3", [cli, "csv", "/dev/null"], { timeout: 3000, stdio: ["ignore", "pipe", "pipe"] }),
      /regular source file/u);
  }
  const normalize = async (kind, content, ...args) => {
    await writeFile(path, content);
    return JSON.parse(execFileSync("python3", [cli, kind, path, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  };
  assert.equal((await normalize("csv", "title;body\nCafé trail;Trail notes\n", "--delimiter", "semicolon")).entries[0].slug, "cafe-trail");
  assert.equal((await normalize("csv", "title\tbody\nTab export\tFixture\n", "--delimiter", "tab")).entries[0].slug, "tab-export");
  await assert.rejects(normalize("csv", "title,body\nTitle,Body,Extra"), /column count/u);
  await assert.rejects(normalize("json", '[{"title":"First","title":"Other","body":"Text"}]'), /Duplicate field/u);
  await assert.rejects(normalize("xml", "<entries><entry><title>First</title><title>Second</title><body>Text</body></entry></entries>"), /Duplicate field/u);
  await assert.rejects(normalize("xml", "<entries><entry><title>First</title><body>Before <em>important</em> after</body></entry></entries>"),
    /Nested XML in entry 1 field body/u);
  const flat = await normalize("xml", "<entries><entry><title>First entry</title><body><![CDATA[Before <em>important</em> after]]></body></entry></entries>");
  assert.equal(flat.entries[0].body, "Before <em>important</em> after");
  await assert.rejects(normalize("csv", "title,body\n東京,Fixture"), /explicit slug/u);
  const wxr = '<rss xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/">' +
    '<channel><item><title>Workshop</title><wp:post_type>workshop</wp:post_type><wp:post_name>workshop</wp:post_name>' +
    '<content:encoded>Fixture notes</content:encoded></item></channel></rss>';
  const mapped = await normalize("wordpress", wxr, "--type-map", "workshop=event");
  assert.equal(parseImport(mapped)[0].content_type_key, "event");
  await assert.rejects(normalize("wordpress", wxr), /between 1 and 100/u);
});

test("preview overlaps a bounded number of reads and preserves the authored order", { timeout: 5000 }, async () => {
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  let active = 0;
  let peak = 0;
  let arrived = 0;
  const entries = Array.from({ length: 12 }, (_, index) => ({ ...article, slug: "fixture-article-" + index }));
  const importer = workflow(async path => {
    if (path.startsWith("/v1/content-types")) return { items: [{ type_key: "article" }] };
    active++;
    peak = Math.max(peak, active);
    if (++arrived === 5) reached.resolve();
    try { await release.promise; }
    finally { active--; }
    return null;
  });
  const preview = importer.preview({ ...document, entries });
  await reached.promise;
  assert.equal(active, 5);
  release.resolve();
  const result = await preview;
  assert.equal(peak, 5);
  assert.deepEqual(result.operations.map(row => row.slug), entries.map(row => row.slug));
});

test("the target content type may be registered beyond the first CMS page", async () => {
  const pages = [];
  const first = Array.from({ length: 200 }, (_, index) => ({ type_key: "model-" + index }));
  const importer = workflow(async path => {
    if (path.startsWith("/v1/content-types?")) {
      const offset = Number(new URL(path, "http://127.0.0.1").searchParams.get("offset"));
      pages.push(offset);
      return { items: offset === 0 ? first : [{ type_key: "article" }], offset, total: 201 };
    }
    return null;
  });
  assert.equal((await importer.preview(document)).operations[0].operation, "create");
  assert.deepEqual(pages, [0, 200]);
});

test("a changing type inventory cannot be used to report a missing model or approve a preview", async () => {
  const first = Array.from({ length: 200 }, (_, index) => ({ type_key: "model-" + index }));
  for (const later of [{ total: 201, items: [{ type_key: "article" }] }, { total: 200, items: [] }]) {
    const importer = workflow(async path => {
      assert.ok(path.startsWith("/v1/content-types?"), "Do not inspect drafts against a moving type inventory");
      const offset = Number(new URL(path, "http://127.0.0.1").searchParams.get("offset"));
      return offset === 0 ? { items: first, offset, total: 202 } : { ...later, offset };
    });
    await assert.rejects(importer.preview(document), { status: 503, message: /changed while paging/u });
  }
});

test("lost create responses reconcile from stored receipts after restart without rewriting edits",async()=>{
  const rows=new Map();
  const batch={...document,entries:[article,{...article,slug:"second-row"},{...article,slug:"third-row"}]};
  let creates=0;
  const cms=async(path,body)=>{
    if(path.startsWith("/v1/content-types"))return {items:[{type_key:"article"}]};
    if(!body)return rows.get(path.split("/").at(-1));
    const row={...body,id:++creates,meta_json:JSON.stringify(body.meta)};
    rows.set(body.slug,row);
    if(creates===2)throw new Error("connection interrupted after commit");
    return row;
  };
  const {plan}=await workflow(cms).preview(batch);
  const partial=await workflow(cms).apply(batch,plan);
  assert.equal(partial.interrupted,true);
  assert.equal(partial.receipts.length,1);
  assert.equal(partial.unconfirmed.position,2);
  rows.get("second-row").body="Editor changes";
  const status=await workflow(cms).progress(batch,plan);
  assert.deepEqual(status.totals,{imported:2,pending:1,conflicts:0,edited:1});
  assert.equal(status.resumable,true);
  assert.doesNotMatch(JSON.stringify(status),/Editor changes|Imported content/);
  await assert.rejects(workflow(cms).progress(document,plan),{status:409});
  assert.equal((await workflow(cms).apply(batch,plan)).applied,true);
  assert.equal(creates,3);
  assert.equal(rows.get("second-row").body,"Editor changes");
});
