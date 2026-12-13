import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { delivery } from "../packages/_theme-kit/cms.mjs";
import { cmsClient } from "../packages/journal-theme/app/cms.mjs";

const article = { id: 7, content_type_key: "article", slug: "one-article", status: "published" };

test("theme delivery keeps slug and expanded entry identities aligned", async t => {
  let summary = article;
  let detail = article;
  let detailRequests = 0;
  const upstream = createServer((request, response) => {
    const expand = request.url.startsWith("/v1/entries/7");
    if (expand) detailRequests += 1;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true, data: expand ? detail : summary }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const origin = `http://127.0.0.1:${upstream.address().port}`;
  for (const client of [delivery(origin), cmsClient(origin)]) {
    summary = article;
    detail = article;
    assert.deepEqual(await client.entry("article", article.slug, true), article);
    detail = { ...article, id: 8 };
    assert.equal(await client.entry("article", article.slug, true), null);
    detail = { ...article, status: "draft" };
    assert.equal(await client.entry("article", article.slug, true), null);
    const requestCount = detailRequests;
    summary = { ...article, slug: "different-article" };
    assert.equal(await client.entry("article", article.slug, true), null);
    assert.equal(detailRequests, requestCount);
  }
});

test("the shared theme ZIP builder validates the manifest with Python optimization enabled", async t => {
  const scratch = await mkdtemp(join(tmpdir(), "cms-theme-package-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const source = fileURLToPath(new URL("../packages/dispatch-theme/", import.meta.url));
  const builder = fileURLToPath(new URL("../packages/_theme-kit/package.py", import.meta.url));
  const manifestPath = join(scratch, "kujo-theme.json");
  await cp(join(source, "kujo-theme.json"), manifestPath);
  await cp(join(source, "package.json"), join(scratch, "package.json"));
  const data = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(manifestPath, JSON.stringify({ ...data, version: "2.0.0" }));
  assert.throws(() => execFileSync("python3", ["-O", builder], { cwd: scratch, stdio: "pipe" }),
    error => String(error.stderr).includes("Theme manifest schema or version does not match"));
});
