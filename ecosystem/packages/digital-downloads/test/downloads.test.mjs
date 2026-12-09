import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDownloadsServer } from "../src/server.mjs";

async function bind(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("downloads require an authenticated paid owner and a configured, verified private file", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-p25-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const orderId = randomUUID();
  const owner = "Bearer cms_session_" + "a".repeat(64);
  const outsider = "Bearer cms_session_" + "b".repeat(64);
  const bytes = "Fictional session booklet.";
  const file = join(root, "liner-notes.txt");
  await writeFile(file, bytes, { mode: 0o600 });
  let active = true;
  let state = "held";
  let refunded_minor = 0;
  let sku = "liner-notes";
  let product = "session-notes";
  const cmsOrigin = await bind(t, createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    res.end(JSON.stringify({ data: { plugins: active ? [{ status: "active", manifest: { key: "digital_downloads" } }] : [] } }));
  }));
  const commerceOrigin = await bind(t, createServer((req, res) => {
    if (req.headers.authorization !== owner || req.url !== "/v1/orders/" + orderId) return res.writeHead(404).end();
    res.end(JSON.stringify({ id: orderId, state, total_minor: 1000, refunded_minor, lines: [{ sku, product, quantity: 1 }] }));
  }));
  const files = { booklet: { sku, product, file: "liner-notes.txt", sha256: createHash("sha256").update(bytes).digest("hex") } };
  assert.throws(() => createDownloadsServer({ cmsOrigin, commerceOrigin, root, files: { booklet: { ...files.booklet, file: "../secret.txt" } } }), /Invalid private download/u);
  const base = await bind(t, createDownloadsServer({ cmsOrigin, commerceOrigin, root, files }));
  async function download(token, status) {
    const headers = token ? { Authorization: token } : {};
    const response = await fetch(base + "/downloads/" + orderId + "/booklet", { headers });
    assert.equal(response.status, status);
    assert.match(response.headers.get("cache-control"), /private.*no-store/u);
    return response;
  }
  await (await download(null, 401)).body.cancel();
  await (await download(owner, 404)).body.cancel();
  state = "paid";
  await (await download(outsider, 404)).body.cancel();
  sku = "different-sku";
  await (await download(owner, 404)).body.cancel();
  sku = "liner-notes";
  product = "other-product";
  await (await download(owner, 404)).body.cancel();
  product = "session-notes";
  const response = await download(owner, 200);
  assert.equal(await response.text(), bytes);
  assert.match(response.headers.get("content-disposition"), /^attachment; filename="liner-notes.txt"$/u);
  refunded_minor = 400;
  assert.equal(await (await download(owner, 200)).text(), bytes);
  refunded_minor = 1000;
  await (await download(owner, 404)).body.cancel();
  refunded_minor = undefined;
  await (await download(owner, 404)).body.cancel();
  refunded_minor = 0;
  active = false;
  await (await download(owner, 404)).body.cancel();
  active = true;
  await writeFile(file, "Edited contents");
  await (await download(owner, 503)).body.cancel();
  await unlink(file);
  await symlink("/dev/null", file);
  await (await download(owner, 503)).body.cancel();
});
