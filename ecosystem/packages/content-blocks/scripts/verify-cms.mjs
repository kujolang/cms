import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { renderDocument } from "../src/blocks.mjs";

const base = new URL(process.env.CMS_BASE_URL ?? "http://127.0.0.1:4200");
if (!["127.0.0.1", "[::1]", "localhost"].includes(base.hostname) || !["http:", "https:"].includes(base.protocol)) {
  throw new Error("This check creates fixtures in a disposable loopback CMS");
}
const token = process.env.CMS_API_TOKEN;
if (!token) throw new Error("Provide the fixture CMS administration token");
const fixture = JSON.parse(await readFile(new URL("../examples/field-guide.json", import.meta.url), "utf8"));
const id = randomUUID();

for (const status of ["draft", "published"]) {
  const slug = `block-fixture-${status}-${id}`;
  const created = await fetch(new URL("/v1/entries", base), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      title: `Block fixture ${status}`, slug, content_type_key: "article", status,
      body: "Portable prose fallback", meta: { blocks: fixture },
    }),
  });
  await created.body?.cancel();
  assert.equal(created.status, 201, `Could not create ${status} fixture`);
  const delivered = await fetch(new URL(`/v1/entries/by-slug/article/${slug}`, base), {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (status === "draft") {
    await delivered.body?.cancel();
    assert.equal(delivered.status, 404, "The draft fixture must stay private");
    continue;
  }
  assert.equal(delivered.status, 200, "The published fixture must be public");
  const { data } = await delivered.json();
  const { blocks } = JSON.parse(data.entry?.meta_json ?? data.meta_json);
  assert.deepEqual(blocks, fixture);
  const html = renderDocument(blocks);
  assert.match(html, /<h2>Planning the first field visit<\/h2>/);
  assert.match(html, /<th scope="row">Monday<\/th>/u);
  assert.match(html, /<ol><li>Choose a route<\/li><li>Record the weather<\/li><\/ol>/u);
  assert.match(html, /<summary>What if it rains\?<\/summary>/);
}
console.log("Rendered published CMS block metadata and verified anonymous draft exclusion.");
