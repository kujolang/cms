import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseImport, workflow } from "../src/import.mjs";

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

test("dry run writes nothing, commits exact drafts once and preserves edits", async () => {
  const entries = new Map();
  const imported = workflow(async (path, body) => {
    if (path.startsWith("/v1/content-types")) return { items: [{ type_key: "article" }] };
    if (path.includes("/by-slug/")) return entries.get(path.split("/").at(-1));
    const next = { ...body, id: entries.size + 1, meta_json: JSON.stringify(body.meta) };
    entries.set(body.slug, next);
    return next;
  });
  const preview = await imported.preview(document);
  assert.equal(preview.operations[0].operation, "create");
  assert.equal(entries.size, 0);
  assert.equal((await imported.apply(document, preview.plan)).receipts[0].operation, "create");
  entries.get(article.slug).body = "An editor's revision.";
  assert.equal((await imported.apply(document, preview.plan)).receipts[0].operation, "reused");
  assert.equal(entries.get(article.slug).body, "An editor's revision.");
  entries.get(article.slug).status = "published";
  await assert.rejects(imported.apply(document, preview.plan), /conflicting/u);
});
