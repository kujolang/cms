import { randomUUID } from "node:crypto";
import { localId, money, PaymentError } from "./contracts.mjs";
import { hostedCheckoutUrl, intents, invoices, sessions } from "./stripe.mjs";

export function openRecurring(database, transaction) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS donation_agreements (
      order_id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL UNIQUE, amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL, created_at INTEGER NOT NULL, session_id TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS donation_invoice_outbox (
      invoice_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES donation_agreements(order_id),
      payment_intent TEXT NOT NULL UNIQUE, period_start INTEGER NOT NULL, period_end INTEGER NOT NULL,
      paid_at INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, UNIQUE(order_id,period_start)
    );
  `);
  const order = database.prepare("SELECT * FROM donation_agreements WHERE order_id=?");
  const attempt = database.prepare("SELECT * FROM donation_agreements WHERE checkout_id=?");
  const byInvoice = database.prepare("SELECT * FROM donation_invoice_outbox WHERE invoice_id=?");
  const reserve = database.prepare("INSERT OR IGNORE INTO donation_agreements VALUES (?,?,?,?,?,NULL)");
  const bind = database.prepare("UPDATE donation_agreements SET session_id=? WHERE order_id=? AND session_id IS NULL");
  const enqueue = database.prepare("INSERT OR IGNORE INTO donation_invoice_outbox VALUES (?,?,?,?,?,?,0)");
  const overlap = database.prepare("SELECT invoice_id FROM donation_invoice_outbox WHERE order_id=? AND period_start<? AND period_end>?");
  const delivered = database.prepare("UPDATE donation_invoice_outbox SET delivered=1 WHERE invoice_id=?");
  return {
    order: (id) => order.get(id),
    attempt: (id) => attempt.get(id),
    invoice: (id) => byInvoice.get(id),
    delivered: (id) => delivered.run(id),
    reserve(id, terms, now) {
      return transaction(() => {
        reserve.run(id, randomUUID(), terms.amount, terms.currency, now);
        const row = order.get(id);
        if (row.amount_minor !== terms.amount || row.currency !== terms.currency) throw mismatch();
        return row;
      });
    },
    bind(id, session) {
      return transaction(() => {
        bind.run(session, id);
        if (order.get(id).session_id !== session) throw mismatch();
      });
    },
    enqueue(receipt) {
      return transaction(() => {
        const prior = byInvoice.get(receipt.invoice_id);
        if (prior && Object.keys(receipt).some(key => prior[key] !== receipt[key])) throw mismatch();
        if (prior) return prior;
        if (overlap.get(receipt.order_id, receipt.period_end, receipt.period_start)) throw mismatch();
        if (!enqueue.run(receipt.invoice_id, receipt.order_id, receipt.payment_intent,
          receipt.period_start, receipt.period_end, receipt.paid_at).changes) throw mismatch();
        return byInvoice.get(receipt.invoice_id);
      });
    },
  };
}

function mismatch() {
  return new PaymentError("The test billing record does not match the approved monthly donation.", 409);
}

function checkedSession(value, order) {
  if (value?.object !== "checkout.session" || value.livemode !== false || value.mode !== "subscription" ||
      !sessions.test(value.id ?? "") || (order.session_id && order.session_id !== value.id) ||
      value.client_reference_id !== order.checkout_id || value.metadata?.donation_attempt !== order.checkout_id ||
      value.amount_total !== order.amount_minor || value.currency !== order.currency.toLowerCase() ||
      !["open", "complete", "expired"].includes(value.status)) throw mismatch();
  return value;
}

function verifiedInvoice(invoice, subscription, order, paidAt) {
  const paid = invoice.payments?.data;
  const payment = paid?.[0];
  const line = invoice.lines?.data?.[0];
  const item = subscription.items?.data?.[0];
  const start = line?.period?.start;
  const end = line?.period?.end;
  const currency = order.currency.toLowerCase();
  if (subscription.collection_method !== "charge_automatically" || subscription.items?.has_more !== false ||
      subscription.items?.data?.length !== 1 || item?.quantity !== 1 || item.price?.livemode !== false ||
      item.price?.currency !== currency || item.price?.unit_amount !== order.amount_minor ||
      item.price?.recurring?.interval !== "month" || item.price?.recurring?.interval_count !== 1 ||
      item.price?.recurring?.usage_type !== "licensed" || item.price?.billing_scheme !== "per_unit" ||
      invoice.collection_method !== "charge_automatically" || !["subscription_create", "subscription_cycle"].includes(invoice.billing_reason) ||
      invoice.status !== "paid" || invoice.currency !== currency || invoice.amount_paid !== order.amount_minor ||
      invoice.amount_remaining !== 0 || invoice.lines?.has_more !== false || invoice.lines?.data?.length !== 1 ||
      line?.amount !== order.amount_minor || line.currency !== currency || line.quantity !== 1 ||
      line.parent?.subscription_item_details?.proration !== false ||
      !/^si_[A-Za-z0-9_]{5,160}$/.test(item.id ?? "") ||
      line.parent.subscription_item_details.subscription_item !== item.id ||
      !/^price_[A-Za-z0-9_]{5,160}$/.test(item.price?.id ?? "") || line.pricing?.price_details?.price !== item.price.id ||
      !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end - start < 28 * 86400 ||
      end - start > 31 * 86400 || !Number.isSafeInteger(paidAt) || paidAt < start || paidAt > 10_000_000_000 ||
      invoice.payments?.has_more !== false || paid?.length !== 1 || payment?.object !== "invoice_payment" ||
      payment.invoice !== invoice.id || payment.livemode !== false || payment.status !== "paid" ||
      payment.currency !== currency || payment.amount_paid !== order.amount_minor || payment.payment?.type !== "payment_intent" ||
      !intents.test(payment.payment?.payment_intent ?? "")) throw mismatch();
  return { invoice_id: invoice.id, order_id: order.order_id, payment_intent: payment.payment.payment_intent,
    period_start: start, period_end: end, paid_at: paidAt };
}

export function recurringDonations(store, provider, bridge, now) {
  async function deliver(receipt) {
    const order = store.order(receipt.order_id);
    if (!receipt.delivered) {
      await bridge.recurringPaid({ order_id: order.order_id, invoice_id: receipt.invoice_id,
        payment_intent: receipt.payment_intent, period_start: receipt.period_start, period_end: receipt.period_end,
        paid_at: receipt.paid_at, amount_minor: order.amount_minor, currency: order.currency, interval: "month" });
      store.delivered(receipt.invoice_id);
    }
    return { accepted: true, invoice_id: receipt.invoice_id, replay: Boolean(receipt.delivered) };
  }

  return {
    async checkout(id) {
      if (typeof id !== "string" || !localId.test(id)) throw new PaymentError("Invalid donation agreement reference.");
      let order = store.order(id);
      if (!order) {
        const approved = await bridge.heldOrder(id, "month");
        order = store.reserve(id, money(approved.amount, approved.currency), now());
      }
      if (!order.session_id && now() - order.created_at >= 23 * 60 * 60 * 1000) throw mismatch();
      const session = checkedSession(order.session_id ? await provider.donationCheckout(order.session_id) :
        await provider.createDonationAgreement(order), order);
      if (!order.session_id) store.bind(id, session.id);
      const url = session.status === "open" ? hostedCheckoutUrl(session.url, session.id) : null;
      if (session.status === "open" && !url) throw mismatch();
      return { order_id: id, currency: order.currency, amount_minor: order.amount_minor, interval: "month",
        provider_session_id: session.id, ...(url && { checkout_url: url }) };
    },

    async reconcile(invoiceId) {
      if (typeof invoiceId !== "string" || !invoices.test(invoiceId)) throw new PaymentError("Invalid recurring invoice reference.");
      const prior = store.invoice(invoiceId);
      if (prior) return deliver(prior);
      const invoice = await provider.donationInvoice(invoiceId);
      const subId = invoice?.parent?.subscription_details?.subscription;
      if (invoice?.id !== invoiceId || invoice.object !== "invoice" || invoice.livemode !== false) throw mismatch();
      if (typeof subId !== "string") return { accepted: true };
      const subscription = await provider.donationSubscription(subId);
      if (subscription?.id !== subId || subscription.object !== "subscription" || subscription.livemode !== false) throw mismatch();
      const attempt = subscription.metadata?.donation_attempt;
      const order = typeof attempt === "string" && localId.test(attempt) ? store.attempt(attempt) : null;
      if (!order) return { accepted: true };
      if (!order.session_id) throw new PaymentError("Retry after the approved checkout session is bound.", 503);
      const checkout = checkedSession(await provider.donationCheckout(order.session_id), order);
      if (checkout.status !== "complete" || checkout.subscription !== subId) throw mismatch();
      return deliver(store.enqueue(verifiedInvoice(invoice, subscription, order, invoice.status_transitions?.paid_at)));
    },
  };
}
