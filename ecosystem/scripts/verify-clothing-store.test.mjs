import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createCommerceServer } from "../packages/commerce/src/server.mjs";
import { createDiscountServer } from "../packages/discounts-coupons/src/server.mjs";
import { createShippingServer } from "../packages/shipping/src/server.mjs";
import { createTaxServer } from "../packages/taxes/src/server.mjs";
import { createPaymentsServer } from "../packages/payments/src/server.mjs";
import { theme } from "../packages/thread-theme/app/theme.mjs";
import { kit } from "../packages/thread-theme/kit.mjs";
import taxRates from "../packages/taxes/examples/rates.json" with { type: "json" };
import shippingRates from "../packages/shipping/examples/rates.json" with { type: "json" };
import coupon from "../packages/discounts-coupons/examples/coupon.json" with { type: "json" };

const site = "https://store.still-loom.example";
const secret = name => "clothing-store-local-fixture-" + name;
const stripeKey = "sk_test_fixture_only";
const webhookSecret = "whsec_test_fixture_only";
const sku = "dockside-overshirt-standard";
const couponCode = "STILL15";
const grossMinor = 8789;

test("B02 uses a confirmed quote and one verified sandbox payment for the Thread storefront", { timeout: 90000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const archive = process.env.B02_BLUEPRINT_ARCHIVE_DIR;
  const { createCheckoutGateway } = archive
    ? await import(pathToFileURL(join(archive, "runtime/checkout-gateway.mjs")).href) : await import("../blueprints/checkout-gateway.mjs");
  const input = await loadBlueprint(archive ? join(archive, "blueprint.json") :
    join(repository, "ecosystem/blueprints/clothing-store/blueprint.json"));
  const selected = await install(env, "thread", "thread-theme", "theme");
  await patch(base, env, "/v1/themes/" + selected.extension.id, {
    status: "active", config: { package_manifest: selected.manifest, package: selected.package,
      storage: selected.storage, settings: { ...selected.manifest.defaults, ...input.value.theme.settings } },
  });
  const services = {
    discounts_coupons: await listen(t, createDiscountServer({ cmsOrigin: base, statusBearer: secret("discount-status"),
      integrationBearer: secret("discount-private"), databasePath: join(scratch, "coupons.sqlite") })),
    taxes: await listen(t, createTaxServer({ cmsOrigin: base, rates: taxRates,
      bearer: secret("tax-private"), databasePath: join(scratch, "taxes.sqlite") })),
  };
  let shop;
  services.shipping = await listen(t, createShippingServer({ cmsOrigin: base, rates: shippingRates,
    commerceOrigin: "http://127.0.0.1:9", lookupBearer: secret("shipping-private"), databasePath: join(scratch, "shipping.sqlite"),
  }));
  shop = await listen(t, createCommerceServer({
    cmsOrigin: base, paymentsBearer: secret("commerce-private"), shippingBearer: secret("shipping-private"),
    databasePath: join(scratch, "commerce.sqlite"), pricing: {
      shippingOrigin: services.shipping, taxesOrigin: services.taxes, discountsOrigin: services.discounts_coupons,
      taxesBearer: secret("tax-private"), discountsBearer: secret("discount-private"), shippingTaxCode: "exempt",
    },
  }));
  services.commerce = shop;
  const fulfillment = await listen(t, createShippingServer({ cmsOrigin: base, rates: shippingRates,
    commerceOrigin: shop, lookupBearer: secret("shipping-private"), databasePath: join(scratch, "fulfillment.sqlite"),
  }));
  const paymentFixtures = new Map();
  const payments = createPaymentsServer({ siteUrl: site, stripeKey, webhookSecret, commerceOrigin: shop,
    commerceBearer: secret("commerce-private"), integrationBearer: secret("checkout-private"),
    adminBearer: secret("payment-admin"), databasePath: join(scratch, "payments.sqlite"),
    stripeFetch: async (address, options) => {
      const target = new URL(address);
      assert.equal(target.origin, "https://api.stripe.com");
      if (target.pathname === "/v1/checkout/sessions" && options.method === "POST") {
        assert.equal(options.body.get("success_url"), site + "/checkout/return");
        assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), String(grossMinor));
        const id = "cs_test_stillloom";
        const attempt = options.body.get("client_reference_id");
        const fixture = { object: "checkout.session", livemode: false, id, mode: "payment", status: "open",
          payment_status: "unpaid", payment_intent: null, amount_total: grossMinor, currency: "usd",
          client_reference_id: attempt, url: "https://checkout.stripe.com/c/pay/" + id,
          metadata: { checkout_attempt: attempt, order_id: options.body.get("metadata[order_id]") },
        };
        paymentFixtures.set(id, fixture);
        return Response.json(fixture);
      }
      const item = paymentFixtures.get(target.pathname.split("/").at(-1));
      if (item && options.method === "GET") return Response.json(item);
      throw new Error("Use the local Stripe protocol fixture only");
    },
  });
  services.payments = await listen(t, payments.server);
  t.after(() => payments.close());
  const plugins = input.value.plugins.filter(item => item.required);
  await Promise.all(plugins.map(plugin => install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const item of plugins) {
    const plugin = records.find(row => row.plugin_key === item.key);
    await patch(base, env, "/v1/plugins/" + plugin.id, {
      status: "active",
      ...(services[item.key] && { config: { ...JSON.parse(plugin.config_json), settings: { service_url: services[item.key] } } }),
    });
  }
  const added = await applyBlueprint(input, request, env);
  assert.equal(added.blocked, false, JSON.stringify(added));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);
  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username, status: "active",
      email: username + "@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const operator = await actor("store-operator", "super_admin");
  const customer = await actor("store-customer", "subscriber");
  const customerCookie = randomBytes(16).toString("hex");
  async function call(service, path, { body, bearer, headers = {}, expected = 200 } = {}) {
    const response = await fetch(service + path, {
      method: body ? "POST" : "GET", body: body && (typeof body === "string" ? body : JSON.stringify(body)),
      headers: { ...headers, ...(bearer && { Authorization: "Bearer " + bearer }), ...(body && { "Content-Type": "application/json" }) },
    });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  }
  await call(shop, "/v1/admin/stock", { body: { sku, available: 2, version: 0 }, bearer: operator });
  await call(services.discounts_coupons, "/v1/admin/coupons", { body: { ...coupon, code: couponCode, eligible_skus: [] },
    bearer: operator,
  });
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/thread-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const gateway = await listen(t, createCheckoutGateway({
    siteOrigin: site, theme: front, commerce: shop, payments: services.payments, paymentsBearer: secret("checkout-private"),
    authenticate: req => req.headers.cookie === "site_session=" + customerCookie ? customer : null,
    routes: [{ path: "/checkout/return", targetPath: "/checkout/return", service: services.payments, methods: ["GET"] }],
  }));
  const listing = await fetch(gateway + "/product/dockside-overshirt");
  assert.equal(listing.status, 200);
  assert.match(await listing.text(), /Add to bag/u);
  const bag = await fetch(gateway + "/cart");
  assert.match(await bag.text(), /href="\/checkout"/u);
  const checkoutPage = await fetch(gateway + "/checkout");
  const checkoutHtml = await checkoutPage.text();
  assert.match(checkoutHtml, /Continue to test payment/u);
  assert.ok(!checkoutHtml.includes("/checkout/orders"));
  const checkout = { country: "US", region: "MI", method: "ground", coupon: couponCode };
  const cart = { request_id: randomUUID(), items: [{ product: "dockside-overshirt", sku, quantity: 1 }], checkout };
  const headers = { Origin: site, Cookie: "site_session=" + customerCookie };
  await call(gateway, "/checkout/quote", { body: cart, headers: { Origin: site }, expected: 401 });
  const quote = await call(gateway, "/checkout/quote", { body: cart, headers });
  assert.deepEqual([quote.subtotal_minor, quote.discount_minor, quote.shipment.amount_minor, quote.tax_minor, quote.total_minor],
    [9200, 1380, 500, 469, grossMinor]);
  const order = { ...cart, checkout: { ...checkout, quote: quote.quote } };
  await call(gateway, "/checkout/order", { body: { ...order, checkout: { ...checkout, quote: "0".repeat(64) } }, headers, expected: 409 });
  const hosted = await call(gateway, "/checkout/order", { body: order, headers });
  assert.equal(hosted.order_id, cart.request_id);
  assert.equal(new URL(hosted.checkout_url).origin, "https://checkout.stripe.com");
  assert.deepEqual(await call(gateway, "/checkout/order", { body: order, headers }), hosted);
  assert.equal((await call(shop, "/v1/orders/" + cart.request_id, { bearer: customer })).state, "held");
  const returned = await fetch(gateway + "/checkout/return?status=paid", { headers });
  assert.equal(returned.status, 200);
  assert.match(await returned.text(), /Checkout closed/u);
  assert.equal((await call(shop, "/v1/orders/" + cart.request_id, { bearer: customer })).state, "held");
  const session = paymentFixtures.get("cs_test_stillloom");
  Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: "pi_fixture_stillloom", url: null });
  const hook = JSON.stringify({ livemode: false, id: "evt_fixture_stillloom", type: "checkout.session.completed",
    data: { object: { object: "checkout.session", id: session.id, client_reference_id: session.client_reference_id } },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret).update(timestamp + "." + hook).digest("hex");
  await call(services.payments, "/webhooks/stripe", { body: hook, expected: 401 });
  for (let attempt = 0; attempt < 2; attempt++) {
    await call(services.payments, "/webhooks/stripe", { body: hook, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + signature } });
  }
  assert.equal((await call(shop, "/v1/orders/" + cart.request_id, { bearer: customer })).state, "paid");
  const shipment = "/v1/shipments/" + cart.request_id;
  const shippingBearer = secret("shipping-private");
  const lookup = await call(shop, "/v1/integrations/fulfillment/" + cart.request_id, { bearer: shippingBearer });
  assert.deepEqual(lookup, { order_id: cart.request_id, status: "paid", has_physical_items: true,
    shipping_method: "ground", fully_refunded: false });
  await call(fulfillment, shipment, { body: { method: "priority" }, bearer: operator, expected: 409 });
  await call(fulfillment, shipment, { body: { method: "ground" }, bearer: customer, expected: 403 });
  const admitted = await call(fulfillment, shipment, { body: { method: "ground" }, bearer: operator });
  assert.equal(admitted.state, "pending");
  assert.deepEqual(await call(fulfillment, shipment, { body: { method: "ground" }, bearer: operator }), admitted);
  assert.equal((await call(fulfillment, shipment, { body: { state: "packed", version: 1 }, bearer: operator })).state, "packed");
  assert.equal((await call(fulfillment, shipment, { body: { state: "shipped", version: 2, tracking: "TEST 0001" },
    bearer: operator })).state, "shipped");
  await call(shop, "/v1/integrations/refunds", { bearer: secret("commerce-private"), body: {
    refund_id: randomUUID(), provider_refund_id: "re_p27_fixture", order_id: cart.request_id,
    amount_minor: grossMinor, currency: "USD", status: "succeeded",
  } });
  await call(fulfillment, shipment, { body: { state: "delivered", version: 3 }, bearer: operator, expected: 409 });
  assert.equal((await call(fulfillment, shipment, { bearer: operator })).state, "shipped");
  const evidence = await call(services.taxes, "/v1/records/" + cart.request_id, { bearer: secret("tax-private") });
  assert.equal(evidence.calculation.tax_minor, 469);
});
