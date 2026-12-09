import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import programs from "../packages/affiliate-manager/examples/programs.json" with { type: "json" };
import commerce from "../packages/commerce/examples/product.json" with { type: "json" };

const site = "https://affiliate-demo.example";
const secret = () => randomBytes(32).toString("hex");
test("P30 records one verified paid referral commission with CMS roles", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const integrationBearer = secret();
  const commerceBearer = secret();
  const paymentsBearer = secret();
  const affiliate = await install(env, "affiliate_manager", "affiliate-manager", "plugin");
  const shopping = await install(env, "commerce", "commerce", "plugin");
  const { createAffiliateServer } = await import(pathToFileURL(join(affiliate.storage.install_root, "src/server.mjs")));
  const { createCommerceServer } = await import(pathToFileURL(join(shopping.storage.install_root, "src/server.mjs")));
  const shop = await listen(t, createCommerceServer({
    cmsOrigin: base, paymentsBearer, affiliateBearer: commerceBearer, databasePath: join(scratch, "shop.sqlite"),
  }));
  const service = await listen(t, createAffiliateServer({ cmsOrigin: base, siteOrigin: site,
    commerceOrigin: shop, commerceBearer, integrationBearer, signingKey: secret(), databasePath: join(scratch, "affiliates.sqlite"), programs,
  }));
  const records = (await request("/v1/plugins")).items;
  for (const [key, service_url] of [["affiliate_manager", service], ["commerce", shop]]) {
    const record = records.find(row => row.plugin_key === key);
    await patch(base, env, "/v1/plugins/" + record.id, { status: "active",
      config: { ...JSON.parse(record.config_json), settings: { service_url } },
    });
  }
  async function account(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username, email: username + "@example.test", status: "active",
      password_hash: secret(), password_salt: secret(),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const admin = await account("affiliate-manager", "super_admin");
  const customer = await account("affiliate-customer", "subscriber");
  const landing = await fetch(service + "/r/workshop-partner", { redirect: "manual" });
  assert.equal(landing.status, 303);
  assert.equal(landing.headers.get("set-cookie"), null);
  const link = new URL(landing.headers.get("location"));
  assert.equal(link.origin, site);
  assert.equal(link.pathname, "/shop");
  const referral_token = link.searchParams.get("referral");
  await landing.body.cancel();
  await request("/v1/content-types", { payload: { type_key: "product", label: "Products" } });
  await request("/v1/entries", { payload: {
    content_type_key: "product", status: "published", slug: "affiliate-jacket", title: "Fictional Jacket", meta: { commerce },
  } });
  async function call(origin, path, credential, payload, expected = 200) {
    const response = await fetch(origin + path, { method: payload ? "POST" : "GET", body: JSON.stringify(payload),
      headers: { Authorization: "Bearer " + credential, ...(payload && { "Content-Type": "application/json" }) },
    });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }
  const sku = "twill-moss-medium";
  await call(shop, "/v1/admin/stock", admin, { sku, available: 1, version: 0 });
  const order_id = randomUUID();
  await call(shop, "/v1/orders", customer, { request_id: order_id, items: [{ product: "affiliate-jacket", sku, quantity: 1 }] }, 201);
  const conversion = { consent: true, order_id, referral_token };
  await call(service, "/v1/conversions", integrationBearer, conversion, 409);
  await call(shop, "/v1/integrations/payments", paymentsBearer, {
    order_id, event_id: "evt_affiliate_fixture", amount_minor: 9200, currency: "USD", status: "paid",
  });
  await call(service, "/v1/conversions", integrationBearer, { ...conversion, consent: false }, 400);
  const paid = await call(service, "/v1/conversions", integrationBearer, conversion, 201);
  assert.equal(paid.commission_minor, 736);
  assert.equal((await call(service, "/v1/conversions", integrationBearer, conversion)).reused, true);
  await call(service, "/v1/report", customer, undefined, 403);
  const report = await call(service, "/v1/report", admin);
  assert.equal(report.totals[0].conversions, 1);
  assert.equal(report.totals[0].unchecked_conversions, 1);
  assert.equal(report.totals[0].checked_commission_minor, 0);
  assert.equal(report.truncated, false);
  assert.equal(report.next_offset, null);
  assert.deepEqual((await call(service, "/v1/report?offset=200", admin)).totals, []);
  const reconcile = "/v1/report/reconcile";
  await call(service, reconcile, customer, { order_id }, 403);
  assert.equal((await call(service, reconcile, admin, { order_id })).state, "clear");
  assert.equal((await call(service, "/v1/report", admin)).totals[0].checked_commission_minor, 736);
  async function refund(amount, reference) {
    return call(shop, "/v1/integrations/refunds", paymentsBearer, { refund_id: randomUUID(), provider_refund_id: reference,
      order_id, amount_minor: amount, currency: "USD", status: "succeeded" });
  }
  await refund(2000, "re_affiliate_partial");
  assert.equal((await call(service, reconcile, admin, { order_id })).state, "partial_refund");
  const partial = (await call(service, "/v1/report", admin)).totals[0];
  assert.equal(partial.checked_commission_minor, 0);
  assert.equal(partial.partial_refunds, 1);
  assert.equal(partial.reversed_commission_minor, 0);
  await refund(7200, "re_affiliate_remaining");
  assert.equal((await call(service, reconcile, admin, { order_id })).state, "full_refund");
  const reversed = (await call(service, "/v1/report", admin)).totals[0];
  assert.equal(reversed.reversed_commission_minor, 736);
  assert.equal(reversed.checked_commission_minor, 0);
  assert.equal(reversed.partial_refunds, 0);
  assert.equal((await call(service, "/v1/conversions", integrationBearer, conversion)).commission_minor, 736);
});
