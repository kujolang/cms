import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createCommerceServer } from "../src/server.mjs";
import { ordersStore } from "../src/orders.mjs";
import { createPricing } from "../src/pricing.mjs";

const bearer = "separate-local-payments-fixture-bearer";
const admin = "cms_session_" + "a".repeat(64);
const buyer = "cms_session_" + "b".repeat(64);
const other = "cms_session_" + "c".repeat(64);
const product = {
  status: "published", content_type_key: "product", slug: "moss-shirt", title: "Moss Shirt",
  meta_json: JSON.stringify({
    commerce: {
      schema: "kujo.cms.commerce.product/v1", currency: "USD", kind: "physical",
      variants: [{ sku: "moss-m", label: "Medium", price_minor: 9200 }, { sku: "moss-l", label: "Large", price_minor: 9500 }],
    },
  }),
};

async function bind(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

async function fixture(t, fulfillment, requireDestination = false) {
  let clock = Date.now();
  let active = true;
  const cmsOrigin = await bind(t, createServer((req, res) => {
    const users = new Map([[admin, 1], [buyer, 2], [other, 3]]);
    const id = users.get(req.headers["x-cms-session"]);
    let data;
    if (req.url === "/v1/extensions/catalog") data = { plugins: [{ status: active ? "active" : "inactive", manifest: { key: "commerce" } }] };
    if (req.url === "/v1/entries/by-slug/product/moss-shirt") data = product;
    if (req.url?.startsWith("/v1/entries?")) {
      const offset = Number(new URL(req.url, "http://fixture.test").searchParams.get("offset"));
      data = { total: 2, items: [product, { ...product, status: "draft" }].slice(offset) };
    }
    if (req.url === "/v1/auth/me" && id) data = { authenticated: true, user: { id, status: "active", permissions: id === 1 ? ["admin.settings"] : [] } };
    res.writeHead(data ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: !!data, data }));
  }));
  const base = await bind(t, createCommerceServer({ cmsOrigin, fulfillment, requireDestination, databasePath: ":memory:", paymentsBearer: bearer, now: () => clock }));
  async function call(path, credential, payload, expected = 200) {
    const headers = credential ? { Authorization: "Bearer " + credential } : {};
    if (payload) headers["Content-Type"] = "application/json";
    const response = await fetch(base + path, { headers, method: payload ? "POST" : "GET", body: JSON.stringify(payload) });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  return { base, call, advance: () => { clock += 31 * 60 * 1000; }, deactivate: () => { active = false; } };
}
const cart = (...skus) => ({ request_id: randomUUID(), items: skus.map(sku => ({ product: "moss-shirt", sku, quantity: 1 })) });
const stock = (sku, available, version = 0) => ({ sku, available, version });
const receipt = order_id => ({ event_id: "sandbox_event_1", order_id, amount_minor: 9200, currency: "USD", status: "paid" });

test("checkout reports invalid encoding as an input error and accepts a corrected request", async t => {
  const { base, call } = await fixture(t);
  const invalid = await fetch(base + "/v1/orders", {
    method: "POST", headers: { Authorization: "Bearer " + buyer, "Content-Type": "application/json" },
    body: Uint8Array.of(0xff),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "Expected JSON" });
  await call("/v1/admin/stock", admin, stock("moss-m", 1));
  assert.equal((await call("/v1/orders", buyer, cart("moss-m"), 201)).total_minor, 9200);
});

test("published variants and exact server price survive checkout replays", async t => {
  const { call } = await fixture(t);
  assert.equal((await call("/v1/products")).products.length, 1);
  assert.deepEqual(await call("/v1/products?offset=1"), { products: [], offset: 1, total: 2, next_offset: null });
  assert.equal((await call("/v1/orders", buyer)).next_offset, null);
  await call("/v1/admin/stock", buyer, stock("moss-m", 1), 403);
  await call("/v1/admin/stock", admin, stock("moss-m", 1));
  const request = cart("moss-m");
  const order = await call("/v1/orders", buyer, request, 201);
  assert.equal(order.total_minor, 9200);
  assert.equal((await call("/v1/orders", buyer, request)).reused, true);
  await call("/v1/orders", buyer, { ...request, items: [{ ...request.items[0], price_minor: 1 }] }, 400);
  await call("/v1/orders/" + order.id, other, undefined, 404);
  assert.equal((await call("/v1/orders", other)).orders.length, 0);
  await call("/v1/integrations/orders/" + order.id, buyer, undefined, 401);
  assert.equal((await call("/v1/integrations/orders/" + order.id, bearer)).status, "held");
  await call("/v1/integrations/payments", bearer, { ...receipt(order.id), amount_minor: 1 }, 409);
  assert.equal((await call("/v1/integrations/payments", bearer, receipt(order.id))).status, "paid");
  assert.equal((await call("/v1/integrations/payments", bearer, receipt(order.id))).status, "paid");
  await call("/v1/integrations/payments", bearer, { ...receipt(order.id), currency: "GBP" }, 409);
  await call("/v1/orders/" + order.id + "/cancel", buyer, {}, 409);
});

test("reservation is atomic when stock is insufficient and on simultaneous checkouts", async t => {
  const { call } = await fixture(t);
  await call("/v1/admin/stock?sku=moss-l", admin, undefined, 404);
  await call("/v1/admin/stock", admin, stock("moss-l", 1));
  const confirmedStock = await call("/v1/admin/stock?sku=moss-l", admin);
  assert.deepEqual(confirmedStock, stock("moss-l", 1, 1));
  await call("/v1/admin/stock?sku=moss-l", buyer, undefined, 403);
  await call("/v1/admin/stock", admin, stock("moss-l", 1), 409);
  await call("/v1/orders", buyer, cart("moss-l", "moss-m"), 409);
  const race = await Promise.allSettled([
    call("/v1/orders", buyer, cart("moss-l"), 201),
    call("/v1/orders", other, cart("moss-l"), 201),
  ]);
  assert.equal(race.filter(item => item.status === "fulfilled").length, 1);
  assert.match(race.find(item => item.status === "rejected").reason.message, /Requested stock is unavailable/u);
});

test("expired reservations release stock and settled funds still reach review after deactivation", async t => {
  const { call, advance, deactivate } = await fixture(t);
  await call("/v1/admin/stock", admin, stock("moss-m", 1));
  const order = await call("/v1/orders", buyer, cart("moss-m"), 201);
  advance();
  assert.equal((await call("/v1/orders/" + order.id, buyer)).state, "cancelled");
  await call("/v1/orders", other, cart("moss-m"), 201);
  deactivate();
  await call("/v1/orders", buyer, cart("moss-m"), 404);
  assert.equal((await call("/v1/integrations/payments", bearer, receipt(order.id))).status, "payment_review");
});

test("legacy shipping evidence comes from confirmed checkout records", t => {
  const root = mkdtempSync(join(tmpdir(), "commerce-shipping-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "commerce.sqlite");
  ordersStore(path).close();
  const db = new DatabaseSync(path);
  db.exec("DROP TABLE order_shipping_evidence");
  const insert = db.prepare("INSERT INTO orders VALUES(?,1,'original','paid','USD',1000,0,0)");
  const rates = db.prepare("INSERT INTO priced_checkouts VALUES(?,?,?)");
  const [plain, confirmed, pending] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [plain, confirmed, pending]) insert.run(id);
  const plan = JSON.stringify({ shipment: { method: "ground" } });
  rates.run(confirmed, plan, "{}");
  rates.run(pending, plan, null);
  db.close();

  const upgraded = ordersStore(path);
  t.after(upgraded.close);
  for (const id of [plain, pending]) assert.deepEqual(upgraded.fulfillment(id), {
    order_id: id, status: "paid", has_physical_items: null, shipping_method: null, fully_refunded: false,
  });
  assert.deepEqual(upgraded.fulfillment(confirmed), {
    order_id: confirmed, status: "paid", has_physical_items: true, shipping_method: "ground", fully_refunded: false,
  });
});

test("stock operators have a protected, paged low-inventory report with exact SKU-prefix scope", async t => {
  const { call } = await fixture(t);
  await call("/v1/admin/stock", admin, stock("moss-a", 4));
  await call("/v1/admin/stock", admin, stock("moss-z", 0));
  await call("/v1/admin/stock", admin, stock("pine-z", 0));
  const low = await call("/v1/admin/stock?prefix=moss&maximum=4&order=low_first", admin);
  assert.deepEqual(low, { items: [stock("moss-z", 0, 1), stock("moss-a", 4, 1)], records: 2, unavailable: 1, next_offset: null });
  assert.deepEqual((await call("/v1/admin/stock?maximum=0", admin)).items.map(row => row.sku), ["moss-z", "pine-z"]);
  for (let i = 0; i < 25; i++) await call("/v1/admin/stock", admin, stock("moss-" + i, 2));
  const first = await call("/v1/admin/stock?prefix=moss", admin);
  assert.equal(first.next_offset, 25);
  assert.equal((await call("/v1/admin/stock?prefix=moss&offset=25", admin)).items.length, 2);
  await call("/v1/admin/stock?prefix=moss", buyer, undefined, 403);
});

test("checkout releases an expired hold without an operator sweep and stock edits reject the resulting stale version", async t => {
  const f = await fixture(t);
  await f.call("/v1/admin/stock", admin, stock("moss-m", 1));
  const prior = await f.call("/v1/orders", buyer, cart("moss-m"), 201);
  const old = await f.call("/v1/admin/stock?sku=moss-m", admin);
  assert.equal(old.available, 0);
  f.advance();
  const next = await f.call("/v1/orders", other, cart("moss-m"), 201);
  assert.notEqual(next.id, prior.id);
  assert.equal((await f.call("/v1/orders/" + prior.id, buyer)).state, "cancelled");
  await f.call("/v1/admin/stock", admin, stock("moss-m", 5, old.version), 409);
});

test("stock reconciliation skips unrelated expiries and commits bounded batches before retry", t => {
  let now = Date.UTC(2026, 11, 11);
  const store = ordersStore(":memory:", () => now);
  t.after(() => store.close());
  store.setStock("focus", 101, 0);
  store.setStock("unrelated", 1, 0);
  const reserve = (sku, buyerId) => store.create(cart(sku), buyerId, [{
    sku, product: "fixture-item", label: "Fixture item", price_minor: 100, currency: "USD", quantity: 1,
  }]);
  reserve("unrelated", 1);
  for (let i = 0; i < 101; i++) reserve("focus", i + 2);
  now += 1_800_001;
  assert.throws(() => store.reconcileStock({ skus: ["focus"] }), { status: 503 });
  assert.equal(store.stock("focus").available, 100);
  assert.equal(store.stock("unrelated").available, 0);
  store.reconcileStock({ prefix: "focus" });
  assert.equal(store.stock("focus").available, 101);
  assert.equal(store.stock("unrelated").available, 0);
});


test("checkout requires an intact upstream quote and a valid shipping revision", async t => {
  let response = Buffer.concat([Buffer.from('{"extra":"'), Buffer.of(255), Buffer.from('"}')]);
  const base = await bind(t, createServer((_request, reply) => reply.end(response)));
  const pricing = createPricing({ shippingOrigin: base, taxesOrigin: base, discountsOrigin: base, taxesBearer: "t".repeat(32),
    discountsBearer: "d".repeat(32), shippingTaxCode: "shipping" });
  const cart = { checkout: { country: "US", method: "ground" } };
  const lines = [{ currency: "USD", tax_code: "standard", kind: "physical", weight_grams: 500, quantity: 1, price_minor: 1000 }];
  await assert.rejects(pricing.plan(cart, lines), { status: 503, message: "Invalid checkout service response" });
  response = JSON.stringify({ methods: [{ method: "ground", currency: "USD", amount_minor: 100 }], revision: null });
  await assert.rejects(pricing.plan(cart, lines), { status: 503, message: "Invalid shipping quote response" });
});


test("order history releases only expired holds on the requesting owner's page", t => {
  let now = Date.now();
  const store = ordersStore(":memory:", () => now);
  t.after(() => store.close());
  store.setStock("moss-m", 2, 0);
  const selection = [{ sku: "moss-m", product: "moss-shirt", label: "Moss", quantity: 1, price_minor: 1000, currency: "USD" }];
  store.create(cart("moss-m"), 2, selection);
  store.create(cart("moss-m"), 3, selection);
  now += 31 * 60_000;
  assert.equal(store.history(2, 0)[0].state, "cancelled");
  assert.equal(store.stock("moss-m").available, 1);
  assert.equal(store.history(2, 0)[0].state, "cancelled");
  assert.equal(store.stock("moss-m").available, 1);
  assert.equal(store.history(3, 0)[0].state, "cancelled");
  assert.equal(store.stock("moss-m").available, 2);
});

test("buyer continuation exposes older orders with stable ordering and separate ownership", async t => {
  const { call } = await fixture(t);
  await call("/v1/admin/stock", admin, stock("moss-m", 2));
  for (let index = 0; index < 51; index++) {
    const order = await call("/v1/orders", buyer, cart("moss-m"), 201);
    await call("/v1/orders/" + order.id + "/cancel", buyer, {});
  }
  await call("/v1/orders", other, cart("moss-m"), 201);
  const first = await call("/v1/orders", buyer);
  assert.equal(first.orders.length, 50);
  assert.equal(first.next_offset, 50);
  const last = await call("/v1/orders?offset=" + first.next_offset, buyer);
  assert.equal(last.orders.length, 1);
  assert.equal(last.next_offset, null);
  assert.ok(first.orders.every(order => order.id !== last.orders[0].id));
  assert.equal((await call("/v1/orders", other)).orders.length, 1);
});

test("physical checkout checks a buyer-bound destination before reservation without repeating it on replay",async t=>{
  const token="F".repeat(42);
  let checks=0, owner=3;
  const order=cart("moss-m");
  const destination=await bind(t,createServer((req,res)=>{
    checks++;
    assert.equal(req.headers.authorization,"Bearer "+token);
    assert.equal(req.url,"/v1/destinations/"+order.request_id);
    res.end(JSON.stringify({buyer_id:owner,order_id:order.request_id,verified:true,expires_at:Date.now()+90000}));
  }));
  const {call}=await fixture(t,{origin:destination,bearer:token});
  await call("/v1/admin/stock",admin,stock("moss-m",1));
  await call("/v1/orders",buyer,order,409);
  owner=2;
  await call("/v1/orders",buyer,order,201);
  assert.equal((await call("/v1/orders",buyer,order)).reused,true);
  assert.equal(checks,2);
});

test("mandatory destination mode blocks physical reservations without a service",async t=>{
  const {call}=await fixture(t,undefined,true);
  await call("/v1/admin/stock",admin,stock("moss-m",1));
  await call("/v1/orders",buyer,cart("moss-m"),503);
});
