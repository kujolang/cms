import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";

export const stripeKey = "sk_test_fixture_only";
export const webhookSecret = "whsec_test_fixture_only";
export const plans = JSON.parse(await readFile(new URL("./plans.json", import.meta.url), "utf8"));

export function stripeFixture(reference, timestamp = Math.floor(Date.now() / 1000), suffix = "") {
  const origin = "https://subscriptions.example.test";
  const ids = { checkout: "cs_test_fixturesubscription" + suffix, subscription: "sub_fixturesubscription" + suffix, item: "si_fixtureitem" + suffix };
  const prices = new Map(plans.map((plan) => [plan.stripe_price, {
    object: "price", id: plan.stripe_price, livemode: false, active: true, type: "recurring", billing_scheme: "per_unit",
    currency: plan.currency.toLowerCase(), unit_amount: plan.amount_minor,
    recurring: { interval: plan.interval, interval_count: 1, usage_type: "licensed" },
  }]));
  const checkout = {
    id: ids.checkout, object: "checkout.session", livemode: false, mode: "subscription", status: "open",
    client_reference_id: reference, metadata: { kujo_subscription: reference }, subscription: null,
    url: "https://checkout.stripe.com/c/pay/" + ids.checkout,
  };
  const item = {
    id: ids.item, current_period_start: timestamp, current_period_end: timestamp + 30 * 86400, quantity: 1,
    price: prices.get(plans[0].stripe_price),
  };
  const subscription = {
    id: ids.subscription, object: "subscription", livemode: false, status: "incomplete", collection_method: "charge_automatically",
    metadata: { kujo_subscription: reference }, cancel_at_period_end: false,
    items: { has_more: false, data: [item] }, latest_invoice: null,
  };
  const invoices = new Map();
  const requests = [];
  const idempotency = new Map();
  function invoice({ paid, advance = false, plan = plans[0], first = false } = {}) {
    if (advance) {
      item.current_period_start = item.current_period_end;
      item.current_period_end += 30 * 86400;
    }
    const invoiceId = "in_fixturesubscript" + suffix + invoices.size;
    subscription.latest_invoice = invoiceId;
    const value = {
      id: invoiceId, object: "invoice", livemode: false, status: paid ? "paid" : "open",
      collection_method: "charge_automatically", billing_reason: first ? "subscription_create" : "subscription_cycle",
      currency: plan.currency.toLowerCase(), amount_paid: paid ? plan.amount_minor : 0, amount_remaining: paid ? 0 : plan.amount_minor,
      parent: { subscription_details: { subscription: ids.subscription } },
      payments: { has_more: false, data: [{
        object: "invoice_payment", invoice: invoiceId, status: paid ? "paid" : "open", livemode: false,
        currency: plan.currency.toLowerCase(), amount_paid: paid ? plan.amount_minor : null,
        payment: { type: "payment_intent", payment_intent: "pi_fixture_" + invoiceId },
      }] },
      lines: { has_more: false, data: [{
        amount: plan.amount_minor, currency: plan.currency.toLowerCase(), quantity: 1,
        parent: { subscription_item_details: { subscription_item: ids.item, proration: false } },
        pricing: { price_details: { price: plan.stripe_price } },
        period: { start: item.current_period_start, end: item.current_period_end },
      }] },
    };
    invoices.set(invoiceId, value);
    return value;
  }
  function signed(type, object, id = operation()) {
    const raw = JSON.stringify({ type, object: "event", livemode: false, id, data: { object } });
    const time = Math.floor(Date.now() / 1000);
    return {
      raw, headers: { "stripe-signature": "t=" + time + ",v1=" +
        createHmac("sha256", webhookSecret).update(time + "." + raw).digest("hex") },
    };
  }
  let count = 0;
  const operation = () => "evt_fixture_sub_" + suffix + count++;
  async function fetchImpl(url, options) {
    const target = new URL(url);
    assert.equal(target.origin, "https://api.stripe.com");
    assert.equal(options.headers.authorization, "Bearer " + stripeKey);
    assert.equal(options.headers["stripe-version"], "2025-08-27.basil");
    requests.push([options.method, target.pathname]);
    const key = options.headers["idempotency-key"];
    if (key && idempotency.has(key)) return Response.json(idempotency.get(key));
    if (options.method === "POST") {
      let result;
      if (target.pathname === "/v1/checkout/sessions") {
        assert.equal(options.body.get("mode"), "subscription");
        assert.equal(options.body.get("success_url"), origin + "/checkout/return");
        assert.equal(options.body.get("subscription_data[metadata][kujo_subscription]"), reference);
        assert.equal(options.body.get("line_items[0][price]"), plans[0].stripe_price);
        assert.equal(options.body.has("customer_email"), false);
        result = checkout;
      } else {
        assert.equal(target.pathname, "/v1/subscriptions/" + ids.subscription);
        if (options.body.has("cancel_at_period_end")) {
          assert.equal(options.body.get("cancel_at_period_end"), "true");
          subscription.cancel_at_period_end = true;
        } else {
          assert.equal(options.body.get("items[0][id]"), ids.item);
          assert.equal(options.body.get("proration_behavior"), "none");
          assert.equal(options.body.get("billing_cycle_anchor"), "unchanged");
          item.price = prices.get(options.body.get("items[0][price]"));
        }
        result = subscription;
      }
      idempotency.set(key, structuredClone(result));
      return Response.json(result);
    }
    const objectId = target.pathname.split("/").at(-1);
    if (prices.has(objectId)) return Response.json(prices.get(objectId));
    if (invoices.has(objectId)) {
      assert.equal(target.searchParams.get("expand[]"), "payments");
      return Response.json(invoices.get(objectId));
    }
    if (objectId === ids.checkout) return Response.json(checkout);
    if (objectId === ids.subscription) return Response.json(subscription);
    throw new Error("Offline fixture refuses unrecognized Stripe traffic.");
  }
  return { origin, prices, checkout, subscription, item, invoice, signed, requests, fetchImpl,
    complete() {
      checkout.status = "complete";
      checkout.subscription = ids.subscription;
      checkout.url = null;
      subscription.status = "active";
    },
  };
}
