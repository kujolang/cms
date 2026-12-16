import { localId, money, origin, PaymentError, readJson } from "./contracts.mjs";
import { checkoutStatus } from "./store.mjs";
import { hostedCheckoutUrl } from "./stripe.mjs";

const resendWindow = 23 * 60 * 60 * 1000;

export function commerceBridge({ baseUrl, bearer, fetchImpl = fetch }) {
  const base = origin(baseUrl, { loopback: true });
  async function call(path, body) {
    const request = {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + bearer, ...(body && { "content-type": "application/json" }) },
      body: body ? JSON.stringify(body) : undefined,
    };
    let response;
    try { response = await fetchImpl(base + path, request); }
    catch { throw new PaymentError("Commerce is temporarily unavailable.", 503); }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404) throw new PaymentError("Commerce order not found.", 404);
      throw new PaymentError("Commerce could not accept the operation.", 502);
    }
    const result = await readJson(response);
    return result?.data ?? result;
  }
  return {
    async heldOrder(orderId, interval = undefined) {
      const order = await call("/v1/integrations/orders/" + encodeURIComponent(orderId));
      if (order?.order_id !== orderId || order.status !== "held" || order.interval !== interval) {
        throw new PaymentError("The Commerce order has no matching payable hold.", 409);
      }
      return money(order.total_minor, order.currency);
    },
    async recurringPaid(receipt) {
      const result = await call("/v1/integrations/donation-invoices", receipt);
      if (result?.invoice_id !== receipt.invoice_id || result?.order_id !== receipt.order_id || result?.status !== "paid") {
        throw new PaymentError("Donations returned an invalid invoice receipt.", 502);
      }
    },
    async paid(event) {
      const order = await call("/v1/integrations/payments", event);
      if (!["paid", "payment_review"].includes(order?.status) ||
          order.order_id !== undefined && order.order_id !== event.order_id) {
        throw new PaymentError("Commerce returned an unknown payment disposition.", 502);
      }
      return order.status;
    },
    async refunded(receipt, total) {
      const order = await call("/v1/integrations/refunds", receipt);
      if (order?.order_id !== receipt.order_id || order.refund_id !== receipt.refund_id ||
          order.currency !== receipt.currency || order.total_minor !== total || !Number.isSafeInteger(order.refunded_minor) ||
          order.refunded_minor < receipt.amount_minor || order.refunded_minor > total) {
        throw new PaymentError("Commerce returned an invalid refund receipt.", 502);
      }
    },
  };
}

export function paymentService(store, provider, commerce, now = Date.now) {
  const pendingDelivery = new Map();

  function state(payment) {
    return {
      order_id: payment.order_id, checkout_id: payment.checkout_id, status: payment.status,
      amount_minor: payment.amount_minor, currency: payment.currency,
      ...(payment.checkout_url && { checkout_url: payment.checkout_url }),
      ...(payment.session_id && { provider_session_id: payment.session_id }),
      ...(payment.intent_id && { payment_reference: payment.intent_id }),
      ...(payment.status === "paid" && { commerce_delivery: store.outbox(payment.checkout_id)?.delivery ?? "pending" }),
    };
  }

  function get(id) {
    if (typeof id !== "string" || !localId.test(id)) throw new PaymentError("Invalid Commerce order reference.");
    const payment = store.order(id);
    if (!payment) throw new PaymentError("Payment not found.", 404);
    return payment;
  }

  async function settle(order) {
    const outbox = store.outbox(order.checkout_id);
    if (!outbox || outbox.delivery !== "pending") return;
    const existing = pendingDelivery.get(order.checkout_id);
    if (existing) return existing;
    const delivery = (async () => {
      try {
        const result = await commerce.paid({
          order_id: order.order_id, event_id: outbox.event_id, amount_minor: order.amount_minor,
          currency: order.currency, status: "paid",
        });
        store.delivered(order.checkout_id, result);
      } catch {
        // The durable outbox survives a receiver failure and retries on reconciliation.
      }
    })();
    pendingDelivery.set(order.checkout_id, delivery);
    try { await delivery; } finally { pendingDelivery.delete(order.checkout_id); }
  }

  async function observe(payment, session, event = null) {
    const url = session.status === "open" ? hostedCheckoutUrl(session.url, session.id) : null;
    if (session.status === "open" && !url) throw new PaymentError("Stripe did not return a hosted checkout destination.", 502);
    const result = store.observeOrder(payment.order_id, session, url, event, now());
    if (result.status === "paid") await settle(result);
    return state(result);
  }

  async function reconcile(order, sessionId = order.session_id, event = null) {
    if (!sessionId) throw new PaymentError("Retry the existing checkout attempt to recover its Stripe session.", 409);
    return observe(order, await provider.retrieveCheckout(sessionId, order), event);
  }

  async function refundState(payment, result) {
    if (result.status === "succeeded") {
      const key = "refund:" + result.request_id;
      let delivery = pendingDelivery.get(key);
      if (!delivery && store.refundDelivery(result.request_id) === "pending") {
        delivery = (async () => {
          try {
            await settle(payment);
            const paidDelivery = store.outbox(payment.checkout_id)?.delivery;
            if (paidDelivery !== "paid" && paidDelivery !== "payment_review") return;
            await commerce.refunded({
              order_id: result.order_id, refund_id: result.request_id, provider_refund_id: result.provider_id,
              amount_minor: result.amount_minor, currency: payment.currency, status: "succeeded",
            }, payment.amount_minor);
            store.refundDelivered(result.request_id);
          } catch {
            // Repeat the refund request or reconciliation to deliver the same receipt.
          }
        })().finally(() => pendingDelivery.delete(key));
        pendingDelivery.set(key, delivery);
      }
      await delivery;
    }
    return {
      request_id: result.request_id, order_id: result.order_id, amount_minor: result.amount_minor,
      status: result.status, ...(result.provider_id && { provider_refund_id: result.provider_id }),
      ...(result.status === "succeeded" && { commerce_delivery: store.refundDelivery(result.request_id) ?? "pending" }),
    };
  }

  return {
    status: (id) => state(get(id)),
    async checkout(id) {
      if (typeof id !== "string" || !localId.test(id)) throw new PaymentError("Invalid Commerce order reference.");
      const existing = store.order(id);
      if (existing?.session_id) return state(existing);
      const approved = await commerce.heldOrder(id);
      const order = store.reserveOrder(id, approved.amount, approved.currency, now());
      if (order.session_id) return state(order);
      if (now() - order.created_at >= resendWindow) throw new PaymentError("Checkout recovery requires operator review after the resend window.", 409);
      return observe(order, await provider.createCheckout(order));
    },
    async compare(id) {
      const order = get(id);
      if (!order.session_id) throw new PaymentError("No Checkout session is linked yet.", 409);
      const remote = await provider.retrieveCheckout(order.session_id, order);
      const current = get(id);
      if (current.session_id !== remote.id) throw new PaymentError("Checkout reference changed.", 409);
      const observed = checkoutStatus(remote);
      const intentMatches = (current.intent_id ?? null) === (remote.payment_intent ?? null);
      return { order_id: id, local: current.status, provider: observed, intent_matches: intentMatches,
        matches: observed === current.status && intentMatches, mode: "test" };
    },
    reconcile: (id) => reconcile(get(id)),
    async webhook(raw, signature, recurring) {
      const event = await provider.verifyEvent(raw, signature, Boolean(recurring));
      if (!event) return { accepted: true };
      if (event.invoice_id) return recurring.reconcile(event.invoice_id);
      const receipt = store.event(event.id);
      if (receipt && receipt.session_id !== event.session_id) throw new PaymentError("Conflicting signed Stripe event reference.", 409);
      const known = store.bySession(event.session_id);
      const payment = known ?? (typeof event.checkout_id === "string" && localId.test(event.checkout_id) ?
        store.byCheckout(event.checkout_id) : null);
      if (!payment) return { accepted: true };
      if (receipt) {
        await settle(payment);
        return { accepted: true, replay: true };
      }
      await reconcile(payment, event.session_id, event);
      return { accepted: true };
    },
    async refund({ order_id, request_id, amount_minor }) {
      const payment = get(order_id);
      if (typeof request_id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request_id)) {
        throw new PaymentError("Supply a UUID refund request ID.");
      }
      money(amount_minor, payment.currency);
      const operation = store.reserveRefund(payment.order_id, request_id, amount_minor, now());
      if (operation.provider_id) return refundState(payment, operation);
      if (now() - operation.created_at >= resendWindow) throw new PaymentError("Refund recovery requires operator review after the resend window.", 409);
      return refundState(payment, store.observeRefund(request_id, await provider.createRefund(payment, operation)));
    },
    async reconcileRefund(requestId) {
      const operation = typeof requestId === "string" && localId.test(requestId) ? store.refund(requestId) : null;
      if (!operation) throw new PaymentError("Refund operation not found.", 404);
      if (!operation.provider_id) throw new PaymentError("Retry the existing refund request to recover its Stripe reference.", 409);
      const payment = get(operation.order_id);
      const verified = store.observeRefund(requestId, await provider.retrieveRefund(operation.provider_id, payment, operation));
      return refundState(payment, verified);
    },
  };
}
