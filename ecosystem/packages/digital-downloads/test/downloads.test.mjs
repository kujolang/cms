import { claimStore } from "../src/claims.mjs";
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
  let malformedMetadata = false;
  let quantity = 1;
  let sku = "liner-notes";
  let product = "session-notes";
  const cmsOrigin = await bind(t, createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    res.end(JSON.stringify({ data: { plugins: active ? [{ status: "active", manifest: { key: "digital_downloads" } }] : [] } }));
  }));
  const commerceOrigin = await bind(t, createServer((req, res) => {
    if (req.headers.authorization !== owner || req.url !== "/v1/orders/" + orderId) return res.writeHead(404).end();
    const entitlement = JSON.stringify({ id: orderId, state, total_minor: 1000, refunded_minor, lines: [null, { sku, product, quantity }] });
    res.end(malformedMetadata ? Buffer.concat([Buffer.from(entitlement.slice(0, -1) + ',"note":"'), Buffer.of(255), Buffer.from('"}')]) : entitlement);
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
  quantity = "1";
  await (await download(owner, 404)).body.cancel();
  quantity = 1;
  const response = await download(owner, 200);
  assert.equal(await response.text(), bytes);
  assert.match(response.headers.get("content-disposition"), /^attachment; filename="liner-notes.txt"$/u);
  malformedMetadata = true;
  await (await download(owner, 503)).body.cancel();
  malformedMetadata = false;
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


test("optional claims expire, stay with the buyer, recheck refunds and atomically limit verified deliveries", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-p25-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstOrder = randomUUID();
  const laterOrder = randomUUID();
  const owner = "cms_session_" + "a".repeat(64);
  const rotated = "cms_session_" + "c".repeat(64);
  const outsider = "cms_session_" + "b".repeat(64);
  const bytes = "Fictional protected guide.";
  const file = join(root, "guide.txt");
  await writeFile(file, bytes, { mode: 0o600 });
  const available = new Map([[firstOrder, 0], [laterOrder, 0]]);
  let refundAfterRead = false;
  let cmsReads = 0;
  let commerceReads = 0;
  let now = 1_797_000_000_000;

  const cmsOrigin = await bind(t, createServer((request, response) => {
    const session = request.headers["x-cms-session"];
    if (request.url === "/v1/auth/me") {
      cmsReads++;
      const id = [owner, rotated].includes(session) ? 11 : session === outsider ? 12 : null;
      if (id === null) return response.writeHead(401).end();
      return response.end(JSON.stringify({ ok: true, data: { authenticated: true, user: { id, status: "active" } } }));
    }
    assert.equal(request.url, "/v1/extensions/catalog");
    assert.equal(session, undefined);
    return response.end(JSON.stringify({ data: { plugins: [{ status: "active", manifest: { key: "digital_downloads" } }] } }));
  }));
  const commerceOrigin = await bind(t, createServer((request, response) => {
    commerceReads++;
    const id = request.url.split("/").at(-1);
    if (![owner, rotated].some(session => request.headers.authorization === "Bearer " + session) || !available.has(id)) {
      return response.writeHead(404).end();
    }
    const refunded = available.get(id);
    if (refundAfterRead && id === laterOrder) available.set(id, 1000);
    return response.end(JSON.stringify({ id, state: "paid", total_minor: 1000, refunded_minor: refunded,
      lines: [{ product: "private-guide", sku: "guide-file", quantity: 1 }] }));
  }));

  const files = { guide: { sku: "guide-file", product: "private-guide", file: "guide.txt",
    sha256: createHash("sha256").update(bytes).digest("hex") } };
  const options = { cmsOrigin, commerceOrigin, root, files, now: () => now,
    policy: { database_path: join(root, "claims.sqlite"), ttl_seconds: 30, max_downloads: 2 } };
  let service = createDownloadsServer(options);
  let base = await bind(t, service);
  async function restart() {
    await new Promise(resolve => service.close(resolve));
    service = createDownloadsServer(options);
    base = await bind(t, service);
  }
  const request = (path, token, payload, headers = {}) => fetch(base + path, {
    method: payload ? "POST" : "GET",
    headers: { ...(token && { Authorization: "Bearer " + token }), ...(payload && { "Content-Type": "application/json" }), ...headers },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  async function expect(path, token, status, body, headers) {
    const reply = await request(path, token, body, headers);
    assert.equal(reply.status, status);
    assert.match(reply.headers.get("cache-control"), /private.*no-store/u);
    return reply;
  }
  async function issue(order = firstOrder) {
    const receipt = await (await expect("/v1/claims", owner, 200, { order_id: order, file_key: "guide" })).json();
    assert.match(receipt.path, /^\/downloads\/claims\/[a-f0-9-]{36}$/u);
    assert.ok(!JSON.stringify(receipt).includes(owner));
    return receipt;
  }

  await (await expect("/v1/claims", null, 401, { order_id: firstOrder, file_key: "guide" })).body.cancel();
  await (await expect("/v1/claims", outsider, 404, { order_id: firstOrder, file_key: "guide" })).body.cancel();
  await (await expect("/downloads/" + firstOrder + "/guide", owner, 404)).body.cancel();
  const expires = await issue();
  assert.equal(expires.expires_at, new Date(now + 30_000).toISOString());
  assert.deepEqual(await issue(), expires);
  const unused = await issue(laterOrder);
  const cancel = token => fetch(base + "/v1/claims/" + unused.claim_id, {
    method: "DELETE", headers: { Authorization: "Bearer " + token },
  });
  const deniedCancellation = await cancel(outsider);
  assert.equal(deniedCancellation.status, 404);
  await deniedCancellation.body.cancel();
  assert.deepEqual(await issue(laterOrder), unused);
  assert.equal((await cancel(rotated)).status, 204);
  await (await expect(unused.path, owner, 404)).body.cancel();
  const replacement = await issue(laterOrder);
  assert.notEqual(replacement.claim_id, unused.claim_id);
  assert.equal(replacement.remaining, unused.remaining);
  const checksBefore = commerceReads;
  await (await expect(expires.path, outsider, 404)).body.cancel();
  await (await expect(expires.path, owner, 404, undefined, { Origin: "https://other.example.test" })).body.cancel();
  assert.equal(commerceReads, checksBefore);
  now += 30_000;
  await (await expect(expires.path, owner, 404)).body.cancel();
  assert.deepEqual((await (await expect("/v1/history", owner, 200)).json()).items, []);

  const one = await issue();
  assert.notEqual(expires.claim_id, one.claim_id);
  await restart();
  await writeFile(file, "Corrupt local contents");
  await (await expect(one.path, rotated, 503)).body.cancel();
  await writeFile(file, bytes);
  const raced = await Promise.all([request(one.path, owner), request(one.path, rotated)]);
  assert.deepEqual(raced.map(reply => reply.status).sort(), [200, 404]);
  const winner = raced.find(reply => reply.status === 200);
  assert.match(winner.headers.get("content-disposition"), /^attachment; filename="guide.txt"$/u);
  assert.equal(await winner.text(), bytes);
  await raced.find(reply => reply !== winner).body.cancel();
  const two = await issue();
  assert.equal(two.remaining, 1);
  assert.equal(await (await expect(two.path, rotated, 200)).text(), bytes);
  await restart();
  await (await expect("/v1/claims", owner, 429, { order_id: firstOrder, file_key: "guide" })).body.cancel();

  const beforeRefund = await issue(laterOrder);
  refundAfterRead = true;
  await (await expect(beforeRefund.path, owner, 404)).body.cancel();
  assert.equal(available.get(laterOrder), 1000);
  await (await expect("/v1/claims", owner, 404, { order_id: laterOrder, file_key: "guide" })).body.cancel();
  const history = await (await expect("/v1/history", rotated, 200)).json();
  assert.deepEqual(history.items.map(item => item.claim_id).sort(), [one.claim_id, two.claim_id].sort());
  assert.ok(history.items.every(item => item.order_id === firstOrder && item.file_key === "guide"));
  assert.equal(history.next_offset, null);
  const find = async (query, actor = rotated) => (await (await expect("/v1/history?" + query, actor, 200)).json()).items;
  assert.equal((await find("order_id=" + firstOrder)).length, 2);
  assert.deepEqual(await find("order_id=" + laterOrder), []);
  assert.deepEqual(await find("file_key=missing"), []);
  const delivered = encodeURIComponent(history.items[0].delivered_at);
  assert.equal((await find("from=" + delivered)).length, 2);
  assert.deepEqual(await find("before=" + delivered), []);
  assert.deepEqual(await find("order_id=" + firstOrder, outsider), []);
  await (await expect("/v1/history?file_key=guide&file_key=other", owner, 400)).body.cancel();
  assert.deepEqual((await (await expect("/v1/history", outsider, 200)).json()).items, []);
  assert.deepEqual((await (await expect("/v1/history?offset=25", owner, 200)).json()).items, []);
  assert.ok(cmsReads > 0);
});

test("filtered delivery history has enough lookahead for real continuation", async t => {
  const folder = await mkdtemp(join(tmpdir(), "download-history-pagination-"));
  const now = Date.UTC(2026, 11, 10);
  const claims = claimStore({ database_path: join(folder, "history.sqlite"), ttl_seconds: 60, max_downloads: 30 }, "fixture", () => now);
  t.after(async () => { claims.close(); await rm(folder, { recursive: true, force: true }); });
  const orderId = randomUUID();
  for (let i = 0; i < 26; i++) {
    const claim = claims.issue(11, orderId, "guide", "digest-test");
    claims.consume(claim.id, 11, "digest-test");
  }
  const filters = { orderId, fileKey: "guide", from: now, before: now + 1 };
  const page = claims.history(11, 0, filters);
  assert.equal(page.length, 26);
  assert.equal(claims.history(11, 25, filters)[0].claim_id, page[25].claim_id);
  assert.deepEqual(claims.history(12, 0, filters), []);
});
