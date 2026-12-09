import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createCommerceServer } from "../packages/commerce/src/server.mjs";
import { createShippingServer } from "../packages/shipping/src/server.mjs";
import rates from "../packages/shipping/examples/rates.json" with { type: "json" };
import { createDownloadsServer } from "../packages/digital-downloads/src/server.mjs";
import commerce from "../packages/commerce/examples/product.json" with { type: "json" };
import downloadFixture from "../packages/digital-downloads/examples/files.json" with { type: "json" };

test("P21 uses pinned CMS activation, published prices and real isolated user sessions", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const paymentsBearer = randomBytes(32).toString("hex");
  const shippingBearer = randomBytes(32).toString("hex");
  const service = await listen(t, createCommerceServer({
    cmsOrigin: base, paymentsBearer, shippingBearer, databasePath: join(scratch, "commerce.sqlite"),
  }));
  const plugin = await install(env, "commerce", "commerce", "plugin");
  const privateRoot = join(scratch, "files");
  await mkdir(privateRoot, { mode: 0o700 });
  const booklet = await readFile(new URL("../packages/digital-downloads/examples/session-booklet.txt", import.meta.url));
  await writeFile(join(privateRoot, "session-booklet.txt"), booklet, { mode: 0o600 });
  const downloads = await listen(t, createDownloadsServer({
    cmsOrigin: base, commerceOrigin: service, root: privateRoot,
    files: { "session-booklet": { ...downloadFixture["session-booklet"], product: "published-jacket", sku: "twill-moss-medium" } },
  }));
  const downloadsPlugin = await install(env, "digital_downloads", "digital-downloads", "plugin");
  const shipping = await listen(t, createShippingServer({
    cmsOrigin: base, commerceOrigin: service, lookupBearer: shippingBearer, databasePath: join(scratch, "shipping.sqlite"), rates,
  }));
  const shippingPlugin = await install(env, "shipping", "shipping", "plugin");
  const actor = async (name, role_key) => {
    const user = await request("/v1/users", { payload: {
      username: name, display_name: name, email: name + "@example.test", role_key, status: "active",
      password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  };
  async function call(path, authorization, body, expected = 200) {
    const response = await fetch(service + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { ...(authorization && { Authorization: "Bearer " + authorization }), ...(body && { "Content-Type": "application/json" }) },
    });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  }
  await call("/v1/products", null, undefined, 404);
  const record = (await request("/v1/plugins")).items.find(row => row.plugin_key === "commerce");
  await patch(base, env, "/v1/plugins/" + plugin.extension.id, {
    status: "active",
    config: { ...JSON.parse(record.config_json), settings: { service_url: service } },
  });
  const downloadRecord = (await request("/v1/plugins")).items.find(row => row.plugin_key === "digital_downloads");
  await patch(base, env, "/v1/plugins/" + downloadsPlugin.extension.id, {
    status: "active", config: { ...JSON.parse(downloadRecord.config_json), settings: { service_url: downloads } },
  });
  const shippingRecord = (await request("/v1/plugins")).items.find(row => row.plugin_key === "shipping");
  await patch(base, env, "/v1/plugins/" + shippingPlugin.extension.id, {
    status: "active", config: { ...JSON.parse(shippingRecord.config_json), settings: { service_url: shipping } },
  });
  await request("/v1/content-types", { payload: { type_key: "product", label: "Product", icon: "box" } });
  for (const status of ["published", "draft"]) {
    await request("/v1/entries", { payload: {
      content_type_key: "product", slug: status + "-jacket", title: "Twill Jacket", status, body: "Fictional jacket",
      meta: { commerce },
    } });
  }
  const products = await call("/v1/products");
  assert.deepEqual(products.products.map(product => product.slug), ["published-jacket"]);
  const manager = await actor("store-super", "super_admin");
  const buyer = await actor("store-buyer", "subscriber");
  const stranger = await actor("store-other", "subscriber");
  const profile = await fetch(base + "/v1/auth/me", { headers: { "x-cms-session": manager } }).then(response => response.json());
  assert.deepEqual(profile.data.user.permissions, ["*"], JSON.stringify(profile.data.user));
  await call("/v1/admin/stock", buyer, { sku: "twill-moss-medium", available: 1, version: 0 }, 403);
  await call("/v1/admin/stock", manager, { sku: "twill-moss-medium", available: 1, version: 0 });
  const cart = { request_id: randomUUID(), items: [{ product: "published-jacket", sku: "twill-moss-medium", quantity: 1 }] };
  const order = await call("/v1/orders", buyer, cart, 201);
  assert.equal(order.total_minor, 9200);
  async function shipment(path, authorization, body, status = 200) {
    const response = await fetch(shipping + path, { method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { ...(authorization && { Authorization: "Bearer " + authorization }), ...(body && { "Content-Type": "application/json" }) },
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  const quote = await shipment("/v1/quote", null, { country: "US", region: "MI", currency: "USD", grams: 1001, subtotal_minor: 9200 });
  assert.equal(quote.methods[0].amount_minor, 550);
  const shipmentPath = "/v1/shipments/" + order.id;
  await shipment(shipmentPath, buyer, { method: "ground" }, 403);
  await shipment(shipmentPath, manager, { method: "ground" }, 409);
  await call("/v1/integrations/orders/" + order.id, shippingBearer, undefined, 401);
  await call("/v1/integrations/fulfillment/" + order.id, paymentsBearer, undefined, 401);
  await call("/v1/orders/" + order.id, stranger, undefined, 404);
  const file = downloads + "/downloads/" + order.id + "/session-booklet";
  const download = token => fetch(file, { headers: { Authorization: "Bearer " + token } });
  const held = await download(buyer);
  assert.equal(held.status, 404);
  await held.body.cancel();
  const settlement = await call("/v1/integrations/payments", paymentsBearer, {
    event_id: "verified_fixture_event", order_id: order.id, amount_minor: 9200, currency: "USD", status: "paid",
  });
  assert.equal(settlement.status, "paid");
  assert.deepEqual(await call("/v1/integrations/fulfillment/" + order.id, shippingBearer), {
    order_id: order.id, status: "paid", has_physical_items: true, shipping_method: null, fully_refunded: false,
  });
  await shipment(shipmentPath, manager, { method: "ground" }, 409);
  await shipment(shipmentPath, manager, undefined, 404);

  await request("/v1/entries", { payload: {
    content_type_key: "product", slug: "digital-sample", title: "Digital Sample", status: "published", body: "Local fixture",
    meta: { commerce: { ...commerce, kind: "digital",
      variants: [{ sku: "digital-fixture", label: "Download", price_minor: 100 }] } },
  } });
  await call("/v1/admin/stock", manager, { sku: "digital-fixture", available: 1, version: 0 });
  const digital = await call("/v1/orders", buyer, { request_id: randomUUID(),
    items: [{ product: "digital-sample", sku: "digital-fixture", quantity: 1 }],
  }, 201);
  await call("/v1/integrations/payments", paymentsBearer, {
    event_id: "digital_fixture_event", order_id: digital.id, amount_minor: 100, currency: "USD", status: "paid",
  });
  assert.deepEqual(await call("/v1/integrations/fulfillment/" + digital.id, shippingBearer), {
    order_id: digital.id, status: "paid", has_physical_items: false, shipping_method: null, fully_refunded: false,
  });
  await shipment("/v1/shipments/" + digital.id, manager, { method: "ground" }, 409);
  assert.equal((await call("/v1/orders/" + order.id, buyer)).state, "paid");
  const denied = await download(stranger);
  assert.equal(denied.status, 404);
  await denied.body.cancel();
  const authorized = await download(buyer);
  assert.equal(authorized.status, 200);
  assert.deepEqual(Buffer.from(await authorized.arrayBuffer()), booklet);
});
