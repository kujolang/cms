import { providerFor } from "@kujolang/commerce";
import { localId, origin, parse, readBytes, SubscriptionError } from "./contracts.mjs";

const seller = providerFor("stripe");
const api = "https://api.stripe.com";
const apiVersion = "2025-08-27.basil";
const sessionId = /^cs_test_[A-Za-z0-9_]{6,160}$/;
const subscriptionId = /^sub_[A-Za-z0-9_]{5,160}$/;
const itemId = /^si_[A-Za-z0-9_]{5,160}$/;
const invoiceId = /^in_[A-Za-z0-9_]{5,160}$/;
const intentId = /^pi_[A-Za-z0-9_]{5,160}$/;
const eventId = /^evt_[A-Za-z0-9_]{5,160}$/;
const states = new Set(["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused"]);

function incompatible() { return new SubscriptionError("Stripe test-mode state conflicts with the approved subscription contract.", 502); }

function approvedPrice(value, plan) {
  return value?.object === "price" && value.livemode === false && value.id === plan.stripe_price &&
    value.currency === plan.currency.toLowerCase() && value.unit_amount === plan.amount_minor &&
    value.type === "recurring" && value.billing_scheme === "per_unit" && value.recurring?.usage_type === "licensed" &&
    value.recurring?.interval === plan.interval && value.recurring.interval_count === 1;
}

export function stripeBilling({ stripeKey, webhookSecret, siteUrl, fetchImpl = fetch, book }) {
  if (!/^(sk|rk)_test_[A-Za-z0-9_]{12,200}$/.test(stripeKey ?? "") ||
      !/^whsec_[A-Za-z0-9_]{16,200}$/.test(webhookSecret ?? "")) {
    throw new Error("Configure Stripe test credentials and a dedicated webhook secret.");
  }
  const returnUrl = origin(siteUrl) + "/checkout/return";

  async function call(path, parameters, idempotency) {
    try {
      const response = await fetchImpl(api + path, {
        method: parameters ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { authorization: "Bearer " + stripeKey, "stripe-version": apiVersion,
          ...(parameters && { "content-type": "application/x-www-form-urlencoded", "idempotency-key": idempotency }) },
        body: parameters ? new URLSearchParams(parameters) : undefined,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error("Stripe did not accept the request.");
      }
      return parse(await readBytes(response.body, 128 * 1024));
    } catch { throw new SubscriptionError("Stripe test-mode operation requires retry or reconciliation.", 503); }
  }
  async function checkPrice(plan) {
    const value = await call("/v1/prices/" + plan.stripe_price);
    if (!approvedPrice(value, plan) || value.active !== true) throw incompatible();
  }
  function checkout(value, reference) {
    if (value?.object !== "checkout.session" || value.livemode !== false || value.mode !== "subscription" ||
        !sessionId.test(value.id ?? "") || value.client_reference_id !== reference ||
        value.metadata?.kujo_subscription !== reference || !["open", "complete", "expired"].includes(value.status)) throw incompatible();
    if (value.status === "complete" && !subscriptionId.test(value.subscription ?? "")) throw incompatible();
    let url = null;
    if (value.status === "open") {
      try { url = new URL(value.url); } catch { throw incompatible(); }
      if (url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
          !url.pathname.endsWith("/" + value.id) || url.href.length > 2400) throw incompatible();
    }
    return { id: value.id, url: url?.href ?? null, status: value.status, provider_id: value.subscription ?? null };
  }
  function subscription(value, id) {
    if (value?.id !== id || value.object !== "subscription" || value.livemode !== false ||
        !localId.test(value.metadata?.kujo_subscription ?? "") || !states.has(value.status) ||
        value.collection_method !== "charge_automatically" || typeof value.cancel_at_period_end !== "boolean") throw incompatible();
    const item = value.items?.data?.[0];
    const plan = book.prices.get(item?.price?.id);
    if (value.items?.has_more !== false || value.items?.data?.length !== 1 || item.quantity !== 1 ||
        !itemId.test(item.id ?? "") || !plan || !approvedPrice(item.price, plan) ||
        !Number.isSafeInteger(item.current_period_start) || !Number.isSafeInteger(item.current_period_end) ||
        item.current_period_start < 0 || item.current_period_end <= item.current_period_start ||
        item.current_period_end > 10_000_000_000) throw incompatible();
    return {
      id, reference: value.metadata.kujo_subscription, state: value.status, canceling: value.cancel_at_period_end,
      plan, item_id: item.id, start: item.current_period_start, end: item.current_period_end,
      invoice_id: invoiceId.test(value.latest_invoice ?? "") ? value.latest_invoice : null,
    };
  }
  async function getSubscription(id) {
    if (!subscriptionId.test(id ?? "")) throw incompatible();
    return subscription(await call("/v1/subscriptions/" + id), id);
  }

  return {
    async start(reference, plan) {
      await checkPrice(plan);
      return checkout(await call("/v1/checkout/sessions", {
        mode: "subscription", success_url: returnUrl, cancel_url: returnUrl,
        client_reference_id: reference, "metadata[kujo_subscription]": reference,
        "subscription_data[metadata][kujo_subscription]": reference,
        "line_items[0][price]": plan.stripe_price, "line_items[0][quantity]": "1",
      }, "kujo-subs-create-" + reference), reference);
    },
    async checkout(id, reference) {
      if (!sessionId.test(id)) throw incompatible();
      const result = checkout(await call("/v1/checkout/sessions/" + id), reference);
      if (result.id !== id) throw incompatible();
      return result;
    },
    getSubscription,
    async paidPeriod(value) {
      if (!value.invoice_id || value.state !== "active") return false;
      const invoice = await call("/v1/invoices/" + value.invoice_id + "?expand%5B%5D=payments");
      if (invoice?.id !== value.invoice_id || invoice.object !== "invoice" || invoice.livemode !== false ||
          invoice.parent?.subscription_details?.subscription !== value.id) throw incompatible();
      if (invoice.status !== "paid") return false;
      const line = invoice.lines?.data?.[0];
      const pair = line?.parent?.subscription_item_details;
      const payments = Array.isArray(invoice.payments?.data) ? invoice.payments.data.filter((payment) => payment?.status === "paid") : [];
      const payment = payments[0];
      return invoice.payments?.has_more === false && payments.length === 1 &&
        payment.object === "invoice_payment" && payment.livemode === false &&
        payment.invoice === invoice.id && payment.status === "paid" && payment.currency === invoice.currency &&
        payment.amount_paid === value.plan.amount_minor && payment.payment?.type === "payment_intent" &&
        intentId.test(payment.payment.payment_intent ?? "") &&
        invoice.collection_method === "charge_automatically" &&
        ["subscription_create", "subscription_cycle"].includes(invoice.billing_reason) &&
        invoice.currency === value.plan.currency.toLowerCase() && invoice.amount_paid === value.plan.amount_minor &&
        invoice.amount_remaining === 0 && invoice.lines?.has_more === false && invoice.lines?.data?.length === 1 &&
        line?.amount === value.plan.amount_minor && line.currency === invoice.currency && line.quantity === 1 &&
        pair?.subscription_item === value.item_id && pair.proration === false &&
        line.pricing?.price_details?.price === value.plan.stripe_price &&
        line.period?.start === value.start && line.period?.end === value.end;
    },
    async cancel(value, idempotency) {
      return subscription(await call("/v1/subscriptions/" + value.id, {
        cancel_at_period_end: "true",
      }, "kujo-subs-cancel-" + idempotency), value.id);
    },
    async change(value, plan, idempotency) {
      await checkPrice(plan);
      return subscription(await call("/v1/subscriptions/" + value.id, {
        "items[0][id]": value.item_id, "items[0][price]": plan.stripe_price, "items[0][quantity]": "1",
        proration_behavior: "none", billing_cycle_anchor: "unchanged",
      }, "kujo-subs-change-" + idempotency), value.id);
    },
    async event(raw, signature) {
      const timestamp = /^t=([1-9][0-9]{8,11}),/.exec(signature ?? "")?.[1];
      if (!timestamp || signature.length > 1000 || signature.split(",").filter((part) => part.startsWith("t=")).length !== 1 ||
          !await seller.verifyWebhook({ raw, request: new Request("https://example.test", {
            headers: { "stripe-signature": signature },
          }), secret: webhookSecret })) throw new SubscriptionError("Invalid Stripe webhook signature.", 401);
      const event = parse(raw);
      if (event?.livemode !== false || !eventId.test(event.id ?? "")) throw new SubscriptionError("Only Stripe test events are accepted.", 422);
      const object = event.data?.object;
      if (event.type === "checkout.session.completed" && object?.object === "checkout.session" && sessionId.test(object.id ?? "")) {
        return { id: event.id, session_id: object.id, reference: object.client_reference_id };
      }
      if (["customer.subscription.updated", "customer.subscription.deleted"].includes(event.type) &&
          object?.object === "subscription" && subscriptionId.test(object.id ?? "")) {
        return { id: event.id, provider_id: object.id };
      }
      const invoiceSubscription = object?.parent?.subscription_details?.subscription;
      if (["invoice.paid", "invoice.payment_failed"].includes(event.type) && object?.object === "invoice" &&
          invoiceId.test(object.id ?? "") && subscriptionId.test(invoiceSubscription ?? "")) {
        return { id: event.id, provider_id: invoiceSubscription };
      }
      return null;
    },
  };
}
