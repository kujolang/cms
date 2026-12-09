import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createPricing } from "../packages/commerce/src/pricing.mjs";
import rates from "../packages/taxes/examples/rates.json" with { type: "json" };
import configuration from "../packages/taxes/examples/stripe-tax.json" with { type: "json" };
import { apiKey, clock, stripeFixture } from "../packages/taxes/fixtures/stripe.mjs";

test("P28 pins tax calculations and preserves auditable private records across deactivation", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const archive = process.env.P28_ARCHIVE_DIR;
  const { createTaxServer } = archive ? await import(pathToFileURL(join(archive, "src/server.mjs")).href) : await import("../packages/taxes/src/server.mjs");
  const bearer = randomBytes(32).toString("hex");
  const service = await listen(t, createTaxServer({ cmsOrigin: base, bearer, databasePath: join(scratch, "tax.sqlite"), rates }));
  const stripe = stripeFixture();
  const provider = await listen(t, createTaxServer({ cmsOrigin: base, bearer, databasePath: join(scratch, "stripe-tax.sqlite"),
    stripeTax: { configuration, apiKey, now: () => clock * 1000, fetchImpl: stripe.fetchImpl } }));
  const installResult = await install(env, "taxes", "taxes", "plugin");
  const installed = (await request("/v1/plugins")).items.find(plugin => plugin.plugin_key === "taxes");
  const plugin = "/v1/plugins/" + installResult.extension.id;
  const payload = { country: "US", region: "MI", currency: "USD", amounts: "exclusive",
    items: [{ id: "first-line", tax_code: "standard", amount_minor: 1150 }],
  };
  async function tax(path, data, expected, credential = bearer, origin = service) {
    const response = await fetch(origin + path, {
      method: data ? "POST" : "GET", body: JSON.stringify(data),
      headers: { ...(credential && { Authorization: "Bearer " + credential }), ...(data && { "Content-Type": "application/json" }) },
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  await tax("/v1/quote", payload, 404);
  await patch(base, env, plugin, { status: "active", config: { ...JSON.parse(installed.config_json), settings: { service_url: service } } });
  await tax("/v1/quote", payload, 401, null);
  const quote = await tax("/v1/quote", payload, 200);
  assert.equal(quote.tax_minor, 69);
  const order = "/v1/records/" + randomUUID();
  const body = { quote: payload, fingerprint: quote.fingerprint };
  assert.equal((await tax(order, body, 201)).reused, false);
  assert.equal((await tax(order, body, 200)).reused, true);
  await tax(order, { ...body, quote: { ...payload, region: "WI" } }, 409);

  const pricing = createPricing({ shippingOrigin: base, discountsOrigin: base, taxesOrigin: provider,
    taxesBearer: bearer, discountsBearer: randomBytes(32).toString("hex"), shippingTaxCode: "shipping" });
  const cart = { request_id: randomUUID(), checkout: { country: "CA", region: "BC", method: "digital" } };
  const item = { currency: "CAD", tax_code: "standard", kind: "digital", quantity: 2, price_minor: 500 };
  await tax("/v1/quote", { ...payload, country: "CA", region: "BC", currency: "CAD" }, 401, null, provider);
  assert.equal(stripe.calls.length, 0);
  const priced = await pricing.plan(cart, [item]);
  assert.equal(priced.tax_minor, 120);
  assert.equal(priced.total_minor, 1120);
  assert.equal(priced.currency, "CAD");
  assert.equal(stripe.calls.length, 1);
  const receiptPath = "/v1/records/" + cart.request_id;
  const accepted = { quote: priced.taxRequest, fingerprint: priced.taxFingerprint };
  stripe.transform(result => ({ ...result, amount_total: result.amount_total + 1 }));
  await assert.rejects(pricing.finalize(cart.request_id, priced), { status: 503 });
  await tax(receiptPath, undefined, 404, bearer, provider);
  stripe.transform(result => result);
  const committed = await pricing.finalize(cart.request_id, priced);
  assert.equal(committed.tax_fingerprint, priced.taxFingerprint);
  const snapshot = await tax(receiptPath, undefined, 200, bearer, provider);
  assert.equal(snapshot.calculation.provider, "stripe_tax_sandbox");
  assert.match(snapshot.calculation.calculation_id, /^taxcalc_/u);
  const providerCalls = stripe.calls.length;
  stripe.transform(() => { throw new Error("Stored receipt must not call the provider"); });
  const replay = await tax(receiptPath, accepted, 200, bearer, provider);
  assert.equal(replay.reused, true);
  assert.deepEqual(replay.calculation, snapshot.calculation);
  await tax(receiptPath, { ...accepted, quote: { ...priced.taxRequest, region: "ON" } }, 409, bearer, provider);
  assert.equal(stripe.calls.length, providerCalls);

  await patch(base, env, plugin, { status: "inactive" });
  await tax("/v1/quote", payload, 404);
  assert.deepEqual((await tax(order, undefined, 200)).calculation, quote);
  await tax("/v1/quote", priced.taxRequest, 404, bearer, provider);
  assert.deepEqual(await tax(receiptPath, undefined, 200, bearer, provider), snapshot);
});
