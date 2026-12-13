import { providerFor } from "@kujolang/commerce";
import { origin, PaymentError, readJson } from "./contracts.mjs";

export const sessions = /^cs_test_[A-Za-z0-9_]{6,160}$/;
export const intents = /^pi_[A-Za-z0-9_]{6,160}$/;
export const refunds = /^re_[A-Za-z0-9_]{6,160}$/;
export const invoices = /^in_[A-Za-z0-9_]{5,160}$/;
const subscriptions = /^sub_[A-Za-z0-9_]{5,160}$/;
export const relevantEvents = new Set([
  "checkout.session.completed", "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed", "checkout.session.expired",
]);
const seller = providerFor("stripe");
const stripeOrigin = "https://api.stripe.com";
const apiVersion = "2025-08-27.basil";

export function stripeTestProvider({ key, webhookSecret, siteUrl, fetchImpl = fetch }) {
  if (!/^(sk|rk)_test_[A-Za-z0-9_]{12,200}$/.test(key ?? "") ||
      !/^whsec_[A-Za-z0-9_]{16,200}$/.test(webhookSecret ?? "")) {
    throw new Error("Use a Stripe test-mode API key and a dedicated webhook signing secret.");
  }
  const site = origin(siteUrl, { loopback: true });

  async function call(path, { method = "GET", parameters, idempotency } = {}) {
    let response;
    try {
      response = await fetchImpl(stripeOrigin + path, {
        method, redirect: "error", signal: AbortSignal.timeout(5000),
        headers: {
          authorization: "Bearer " + key, "stripe-version": apiVersion,
          ...(parameters && { "content-type": "application/x-www-form-urlencoded" }),
          ...(idempotency && { "idempotency-key": idempotency }),
        },
        body: parameters ? new URLSearchParams(parameters) : undefined,
      });
    } catch {
      throw new PaymentError("Stripe operation needs retry or reconciliation.", 503);
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new PaymentError("Stripe operation needs retry or reconciliation.", 503);
    }
    return readJson(response);
  }

  function checkout(value, order) {
    if (value?.object !== "checkout.session" || value.livemode !== false || !sessions.test(value.id ?? "") ||
        value.mode !== "payment" || value.client_reference_id !== order.checkout_id ||
        value.metadata?.checkout_attempt !== order.checkout_id || value.metadata?.order_id !== order.order_id ||
        value.amount_total !== order.amount_minor || (typeof value.currency !== "string" || value.currency.toUpperCase() !== order.currency) ||
        !["open", "complete", "expired"].includes(value.status) ||
        !["paid", "unpaid", "no_payment_required"].includes(value.payment_status) ||
        (value.payment_status === "paid" && (value.status !== "complete" || !intents.test(value.payment_intent ?? "")))) {
      throw new PaymentError("Stripe Checkout does not match the approved test-mode order.", 502);
    }
    return value;
  }

  function refund(value, payment, operation) {
    if (value?.object !== "refund" || value.livemode === true || !refunds.test(value.id ?? "") ||
        value.amount !== operation.amount_minor || (typeof value.currency !== "string" || value.currency.toUpperCase() !== payment.currency) ||
        value.payment_intent !== payment.intent_id || value.metadata?.payment_refund !== operation.request_id ||
        !["pending", "requires_action", "succeeded", "failed", "canceled"].includes(value.status)) {
      throw new PaymentError("Stripe refund does not match the authorized operation.", 502);
    }
    return value;
  }

  return {
    async createDonationAgreement(order) {
      return call("/v1/checkout/sessions", {
        method: "POST", idempotency: "kujo-donation-" + order.checkout_id,
        parameters: {
          mode: "subscription", success_url: site + "/checkout/return", cancel_url: site + "/checkout/return",
          client_reference_id: order.checkout_id, "metadata[donation_attempt]": order.checkout_id,
          "subscription_data[metadata][donation_attempt]": order.checkout_id,
          "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": order.currency.toLowerCase(),
          "line_items[0][price_data][unit_amount]": String(order.amount_minor),
          "line_items[0][price_data][recurring][interval]": "month",
          "line_items[0][price_data][product_data][name]": "Kujo CMS monthly test donation",
        },
      });
    },
    donationCheckout(id) {
      if (!sessions.test(id)) throw new PaymentError("Invalid Stripe test Checkout reference.");
      return call("/v1/checkout/sessions/" + id);
    },
    donationSubscription(id) {
      if (!subscriptions.test(id)) throw new PaymentError("Invalid Stripe test subscription reference.");
      return call("/v1/subscriptions/" + id);
    },
    donationInvoice(id) {
      if (!invoices.test(id)) throw new PaymentError("Invalid Stripe test invoice reference.");
      return call("/v1/invoices/" + id + "?expand%5B%5D=payments");
    },
    async createCheckout(order) {
      const data = await call("/v1/checkout/sessions", {
        method: "POST", idempotency: "kujo-" + order.checkout_id,
        parameters: {
          mode: "payment", success_url: site + "/checkout/return", cancel_url: site + "/checkout/return",
          client_reference_id: order.checkout_id,
          "metadata[checkout_attempt]": order.checkout_id, "metadata[order_id]": order.order_id,
          "line_items[0][quantity]": "1",
          "line_items[0][price_data][currency]": order.currency.toLowerCase(),
          "line_items[0][price_data][unit_amount]": String(order.amount_minor),
          "line_items[0][price_data][product_data][name]": "Kujo CMS order",
        },
      });
      return checkout(data, order);
    },
    async retrieveCheckout(id, order) {
      if (!sessions.test(id)) throw new PaymentError("Invalid Stripe test Checkout reference.");
      const result = checkout(await call("/v1/checkout/sessions/" + id), order);
      if (result.id !== id) throw new PaymentError("Stripe returned a different checkout reference.", 502);
      return result;
    },
    async createRefund(payment, operation) {
      return refund(await call("/v1/refunds", {
        method: "POST", idempotency: "kujo-refund-" + operation.request_id,
        parameters: {
          payment_intent: payment.intent_id, amount: String(operation.amount_minor),
          "metadata[payment_refund]": operation.request_id,
        },
      }), payment, operation);
    },
    async retrieveRefund(id, payment, operation) {
      if (!refunds.test(id)) throw new PaymentError("Invalid Stripe refund reference.");
      const result = refund(await call("/v1/refunds/" + id), payment, operation);
      if (result.id !== id) throw new PaymentError("Stripe returned a different refund reference.", 502);
      return result;
    },
    async verifyEvent(raw, signature, recurring = false) {
      const timestamp = /^t=([1-9][0-9]{8,11}),/.exec(signature ?? "")?.[1];
      if (!timestamp || signature.length > 1000 || signature.split(",").filter((part) => part.startsWith("t=")).length !== 1) {
        throw new PaymentError("Invalid Stripe webhook signature.", 401);
      }
      if (!await seller.verifyWebhook({
        raw, request: new Request("https://example.test", { headers: { "stripe-signature": signature } }),
        secret: webhookSecret,
      })) throw new PaymentError("Invalid Stripe webhook signature.", 401);
      let event;
      try { event = JSON.parse(raw); }
      catch { throw new PaymentError("Invalid Stripe webhook JSON."); }
      if (event?.livemode !== false || !/^evt_[A-Za-z0-9_]{4,160}$/.test(event.id ?? "")) {
        throw new PaymentError("Only Stripe test-mode events are accepted.", 422);
      }
      const object = event.data?.object;
      if (recurring && event.type === "invoice.paid") {
        if (object?.object !== "invoice" || !invoices.test(object.id ?? "")) throw new PaymentError("Invalid signed invoice reference.");
        return { invoice_id: object.id };
      }
      if (!relevantEvents.has(event.type) || object?.mode === "subscription") return null;
      if (object?.object !== "checkout.session" || !sessions.test(object.id ?? "")) {
        throw new PaymentError("Invalid signed Checkout reference.");
      }
      return { id: event.id, session_id: object.id, checkout_id: object.client_reference_id };
    },
  };
}

export function hostedCheckoutUrl(value, id) {
  if (!value) return null;
  const url = new URL(value);
  if (url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
      !url.pathname.endsWith("/" + id) || url.href.length > 2400) {
    throw new PaymentError("Invalid Stripe test checkout destination.", 502);
  }
  return url.href;
}
