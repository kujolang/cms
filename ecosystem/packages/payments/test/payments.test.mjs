import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPaymentsServer } from "../src/server.mjs";

import { stripeTestProvider } from "../src/stripe.mjs";
import { openPayments } from "../src/store.mjs";

const adminBearer = "admin-fixture-bearer-0123456789012345";
const integrationBearer = "integration-fixture-bearer-0123456789";
const commerceBearer = "commerce-fixture-bearer-0123456789012";
const stripeKey = "sk_test_fixture_only";
const webhookSecret = "whsec_fixtureNotAnActualStripeCredential";
const orderId = "northline-fixture-order";
const sessionId = "cs_test_sandboxCheckoutFixture";
const intentId = "pi_sandboxPaymentFixture";
const stripe = "https://api.stripe.com";
const commerce = "http://127.0.0.1:4337";
const page = "https://checkout.stripe.com/c/pay/" + sessionId;

async function fixture(t) {
  const scratch = await mkdtemp(join(tmpdir(), "p22-payments-"));
  const databasePath = join(scratch, "payments.sqlite");
  const instances = [];
  t.after(async () => {
    await Promise.all(instances.map((application) => application.close()));
    await rm(scratch, { recursive: true, force: true });
  });
  const calls = [];
  const actions = [];
  const refundActions = [];
  let session;
  let orderStatus = "held";
  let disposition = "paid";
  let callbackFails = false;
  let firstReplyFails = false;
  const refundRecords = new Map();
  const knownCreations = new Set();

  const stripeFetch = async (address, options) => {
    const url = new URL(address);
    assert.equal(url.origin, stripe);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer " + stripeKey);
    calls.push({ path: url.pathname, method: options.method, key: options.headers["idempotency-key"] });
    if (url.pathname === "/v1/checkout/sessions" && options.method === "POST") {
      const sent = options.body;
      assert.equal(sent.get("mode"), "payment");
      assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "1000");
      assert.equal(sent.get("line_items[0][price_data][currency]"), "usd");
      assert.equal(sent.get("metadata[order_id]"), orderId);
      assert.equal(sent.get("client_reference_id"), sent.get("metadata[checkout_attempt]"));
      assert.equal(options.headers["idempotency-key"], "kujo-" + sent.get("client_reference_id"));
      knownCreations.add(options.headers["idempotency-key"]);
      session ??= {
        object: "checkout.session", livemode: false, id: sessionId, mode: "payment",
        status: "open", payment_status: "unpaid", payment_intent: null, amount_total: 1000, currency: "usd",
        client_reference_id: sent.get("client_reference_id"), url: page,
        metadata: { checkout_attempt: sent.get("client_reference_id"), order_id: orderId },
      };
      if (firstReplyFails) { firstReplyFails = false; throw new Error("Fixture transport fault after provider commit"); }
      return Response.json(session);
    }
    if (url.pathname === "/v1/checkout/sessions/" + sessionId) return Response.json(session);
    if (url.pathname === "/v1/refunds" && options.method === "POST") {
      const details = options.body;
      const requestId = details.get("metadata[payment_refund]");
      assert.equal(details.get("payment_intent"), intentId);
      assert.equal(options.headers["idempotency-key"], "kujo-refund-" + requestId);
      const refund = {
        object: "refund", status: "pending", id: "re_sandbox" + requestId.replaceAll("-", ""),
        amount: Number(details.get("amount")), currency: "usd", payment_intent: intentId,
        metadata: { payment_refund: requestId },
      };
      refundRecords.set(refund.id, refund);
      return Response.json(refund);
    }
    if (url.pathname.startsWith("/v1/refunds/")) {
      return Response.json(refundRecords.get(url.pathname.split("/").at(-1)));
    }
    throw new Error("Unexpected Stripe fixture call " + url.pathname);
  };
  const commerceFetch = async (address, options) => {
    assert.equal(options.headers.authorization, "Bearer " + commerceBearer);
    assert.equal(options.redirect, "error");
    if (address === commerce + "/v1/integrations/orders/" + orderId) {
      return Response.json({ order_id: orderId, status: orderStatus, total_minor: 1000, currency: "USD" });
    }
    if (address === commerce + "/v1/integrations/payments") {
      actions.push(JSON.parse(options.body));
      if (callbackFails) return new Response(null, { status: 503 });
      if (disposition === "paid") orderStatus = "paid";
      return Response.json({ order_id: orderId, status: disposition });
    }
    if (address === commerce + "/v1/integrations/refunds") {
      const receipt = JSON.parse(options.body);
      refundActions.push(receipt);
      if (callbackFails) return new Response(null, { status: 503 });
      return Response.json({ order_id: receipt.order_id, refund_id: receipt.refund_id, currency: receipt.currency,
        refunded_minor: receipt.amount_minor, total_minor: 1000 });
    }
    throw new Error("Unexpected Commerce fixture call.");
  };

  async function start() {
    const application = createPaymentsServer({
      siteUrl: "https://payments.example.test", stripeKey, webhookSecret, commerceOrigin: commerce,
      commerceBearer, integrationBearer, adminBearer, databasePath, stripeFetch, commerceFetch,
    });
    instances.push(application);
    await new Promise((done) => application.server.listen(0, "127.0.0.1", done));
    const base = "http://127.0.0.1:" + application.server.address().port;
    async function request(path, { body, bearer = "", headers = {} } = {}) {
      return fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: { ...(body && { "content-type": "application/json" }), ...(bearer && { authorization: "Bearer " + bearer }), ...headers },
        body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined,
      });
    }
    return {
      application, request,
      integration: (path, body) => request("/v1/integrations/" + path, { body, bearer: integrationBearer }),
      operator: (path, body) => request("/v1/admin/" + path, { body, bearer: adminBearer }),
    };
  }
  return {
    initial: await start(), start, calls, actions, refundActions, knownCreations,
    paid() { Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: intentId, url: null }); },
    awaiting() { Object.assign(session, { status: "complete", payment_status: "unpaid", payment_intent: intentId, url: null }); },
    delayedOpen() { Object.assign(session, { status: "open", payment_status: "unpaid", payment_intent: null, url: page }); },
    invalidTotal() { session.amount_total = 1001; },
    failCallback() { callbackFails = true; },
    restoreCallback() { callbackFails = false; },
    lateHold() { disposition = "payment_review"; },
    dropCreationReply() { firstReplyFails = true; },
    completeRefund(id) { refundRecords.get(id).status = "succeeded"; },
    event(id, type = "checkout.session.completed", extra = {}) {
      const data = { object: "checkout.session", id: sessionId, client_reference_id: session?.client_reference_id, payment_status: "paid" };
      return { id: "evt_" + id, type, livemode: false, data: { object: data }, ...extra };
    },
  };
}

function signed(event, seconds = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(event, null, 2);
  const signature = createHmac("sha256", webhookSecret).update(`${seconds}.${body}`).digest("hex");
  return { body, headers: { "stripe-signature": `t=${seconds},v1=${signature}` } };
}

test("hosted checkout uses the held total and only a verified authoritative payment advances Commerce", async (t) => {
  const f = await fixture(t);
  const { request, integration, operator } = f.initial;
  assert.equal((await request("/v1/integrations/checkout", { body: { order_id: orderId } })).status, 401);
  assert.equal((await integration("checkout", { order_id: orderId, amount_minor: 1 })).status, 400);
  const checkout = await integration("checkout", { order_id: orderId });
  assert.equal(checkout.status, 200);
  assert.equal((await checkout.json()).checkout_url, page);
  assert.equal((await integration("checkout", { order_id: orderId })).status, 200);
  assert.equal(f.knownCreations.size, 1);
  assert.equal((await request("/checkout/return?paid=1")).status, 200);
  assert.deepEqual(f.actions, []);
  const early = f.event("early");
  f.awaiting();
  assert.equal((await request("/webhooks/stripe", signed(early))).status, 200);
  assert.equal((await (await integration("orders/" + orderId)).json()).status, "pending");
  assert.deepEqual(f.actions, []);
  const compare = () => operator("compare", { order_id: orderId });
  assert.equal((await (await compare()).json()).matches, true);
  f.paid();
  assert.deepEqual(await (await compare()).json(), { order_id: orderId, local: "pending", provider: "paid",
    matches: false, intent_matches: true, mode: "test" });
  assert.equal((await (await integration("orders/" + orderId)).json()).status, "pending");
  assert.deepEqual(f.actions, []);
  const verified = f.event("confirmed", "checkout.session.async_payment_succeeded");
  const expiredSignature = signed(verified, Math.floor(Date.now() / 1000) - 600);
  assert.equal((await request("/webhooks/stripe", expiredSignature)).status, 401);
  const changedBody = signed(verified);
  changedBody.body += " ";
  assert.equal((await request("/webhooks/stripe", changedBody)).status, 401);
  assert.equal((await request("/webhooks/stripe", signed({ ...verified, livemode: true }))).status, 422);
  f.invalidTotal();
  assert.equal((await compare()).status, 502);
  assert.equal((await request("/webhooks/stripe", signed(verified))).status, 502);
  assert.equal(f.actions.length, 0);
});

test("duplicates and out-of-order observations converge to one paid event and retain late-review disposition", async (t) => {
  const f = await fixture(t);
  const { integration, request, operator } = f.initial;
  await integration("checkout", { order_id: orderId });
  f.lateHold();
  f.paid();
  const event = signed(f.event("late", "checkout.session.async_payment_succeeded"));
  const accepted = await request("/webhooks/stripe", event);
  assert.equal(accepted.status, 200);
  assert.equal(f.actions.length, 1);
  assert.deepEqual(f.actions[0], {
    order_id: orderId, event_id: f.actions[0].event_id, amount_minor: 1000, currency: "USD", status: "paid",
  });
  assert.equal((await (await request("/webhooks/stripe", event)).json()).replay, true);
  f.delayedOpen();
  assert.equal((await request("/webhooks/stripe", signed(f.event("older")))).status, 200);
  const status = await (await integration("orders/" + orderId)).json();
  assert.equal(status.status, "paid");
  assert.equal(status.commerce_delivery, "payment_review");
  assert.equal(f.actions.length, 1);
  assert.equal((await (await operator("summary")).json()).undelivered, 0);
});

test("an interrupted checkout and failed Commerce delivery recover the same reserved operations after restart", async (t) => {
  const f = await fixture(t);
  f.dropCreationReply();
  assert.equal((await f.initial.integration("checkout", { order_id: orderId })).status, 503);
  await f.initial.application.close();
  const { integration, request, operator } = await f.start();
  assert.equal((await integration("checkout", { order_id: orderId })).status, 200);
  assert.equal(f.knownCreations.size, 1);
  assert.equal(f.calls.filter((call) => call.path === "/v1/checkout/sessions").length, 2);
  f.paid();
  f.failCallback();
  assert.equal((await request("/webhooks/stripe", signed(f.event("outbox")))).status, 200);
  assert.equal((await (await operator("summary")).json()).undelivered, 1);
  const beforeReport = f.calls.length;
  const queue = await (await operator("reconciliation")).json();
  assert.equal(f.calls.length, beforeReport);
  for (const filter of ["kind=refund", "order_id=unrelated-order", "delivery=payment_review",
    "before=" + encodeURIComponent(new Date(queue.items[0].created_at).toISOString())]) {
    assert.deepEqual((await (await operator("reconciliation?" + filter)).json()).items, []);
  }
  const scope = new URLSearchParams({ kind: "payment", order_id: orderId, delivery: "pending", order: "latest" });
  assert.deepEqual((await (await operator("reconciliation?" + scope)).json()).items, queue.items);
  assert.equal((await operator("reconciliation?order=unknown")).status, 400);
  assert.deepEqual(queue.items.map(({ kind, reference, status, delivery }) => ({ kind, reference, status, delivery })), [
    { kind: "payment", reference: orderId, status: "paid", delivery: "pending" },
  ]);
  assert.equal((await request("/v1/admin/reconciliation")).status, 401);
  f.restoreCallback();
  const recovered = await (await operator("reconcile", { order_id: orderId })).json();
  assert.equal(recovered.commerce_delivery, "paid");
  assert.deepEqual(await (await operator("reconciliation")).json(), { items: [], next_offset: null });
  assert.equal(f.actions.length, 2);
  assert.equal(f.actions[0].event_id, f.actions[1].event_id);
});

test("test-mode refunds reserve available funds and reuse persisted provider idempotency keys", async (t) => {
  const f = await fixture(t);
  const { integration, request, operator } = f.initial;
  await integration("checkout", { order_id: orderId });
  const denied = await operator("refunds", { order_id: orderId, request_id: randomUUID(), amount_minor: 100 });
  assert.equal(denied.status, 409);
  f.paid();
  assert.equal((await request("/webhooks/stripe", signed(f.event("pay_for_refund")))).status, 200);
  const fields = { order_id: orderId, request_id: randomUUID(), amount_minor: 700 };
  const first = await operator("refunds", fields);
  assert.equal(first.status, 200);
  const original = await first.json();
  assert.equal(original.status, "pending");
  assert.equal((await operator("refunds", { ...fields, amount_minor: 600 })).status, 409);
  assert.equal((await operator("refunds", { ...fields, request_id: randomUUID(), amount_minor: 400 })).status, 409);
  assert.deepEqual(await (await operator("refunds", fields)).json(), original);
  assert.equal(f.calls.filter((call) => call.path === "/v1/refunds" && call.method === "POST").length, 1);
  f.completeRefund(original.provider_refund_id);
  f.failCallback();
  const unreturned = await (await operator("reconcile-refund", { request_id: fields.request_id })).json();
  assert.equal(unreturned.status, "succeeded");
  assert.equal(unreturned.commerce_delivery, "pending");
  await f.initial.application.close();
  f.restoreCallback();
  const restarted = await f.start();
  const reconciled = await (await restarted.operator("reconcile-refund", { request_id: fields.request_id })).json();
  assert.equal(reconciled.commerce_delivery, "delivered");
  assert.deepEqual(f.refundActions, Array(2).fill({ order_id: orderId, refund_id: fields.request_id,
    provider_refund_id: original.provider_refund_id, amount_minor: 700, currency: "USD", status: "succeeded" }));
  assert.equal((await (await restarted.integration("orders/" + orderId)).json()).status, "paid");
  assert.equal((await (await restarted.operator("summary")).json()).pending_refunds, 0);
  assert.equal((await (await restarted.operator("refunds", fields)).json()).commerce_delivery, "delivered");
  assert.equal(f.refundActions.length, 2);
});

test("startup rejects live credentials before starting any payment operation", () => {
  assert.throws(() => createPaymentsServer({
    siteUrl: "https://payments.example.test", stripeKey: "sk_live_nonCredentialFixture",
    webhookSecret, commerceOrigin: commerce, commerceBearer, integrationBearer, adminBearer,
  }), /Stripe test-mode API key/);
});

test("local reconciliation can put the latest unsettled payment first without touching stored state", async t => {
  const folder = await mkdtemp(join(tmpdir(), "payments-reconciliation-order-"));
  const store = openPayments(join(folder, "state.sqlite"));
  t.after(async () => { store.close(); await rm(folder, { recursive: true, force: true }); });
  const at = Date.UTC(2026, 11, 9);
  store.reserveOrder("older", 1000, "USD", at);
  store.reserveOrder("newer", 1000, "USD", at + 10);
  const scope = { offset: 0, kind: "payment", orderId: null, delivery: null, before: null };
  const references = latest => store.reconciliation({ ...scope, latest }).map(row => row.reference);
  assert.deepEqual(references(false), ["older", "newer"]);
  assert.deepEqual(references(true), ["newer", "older"]);
  assert.equal(store.summary().incomplete, 2);
});

test("a settled checkout cannot acquire a different payment intent on a later observation", async t => {
  const folder = await mkdtemp(join(tmpdir(), "payments-intent-"));
  const store = openPayments(join(folder, "state.sqlite"));
  t.after(async () => { store.close(); await rm(folder, { recursive: true, force: true }); });
  const at = Date.UTC(2026, 11, 9);
  store.reserveOrder(orderId, 1000, "USD", at);
  const paid = { id: sessionId, status: "complete", payment_status: "paid", payment_intent: intentId };
  store.observeOrder(orderId, paid, null, null, at);
  const settled = store.order(orderId);
  assert.throws(() => store.observeOrder(orderId, { ...paid, payment_intent: "pi_different_fixture" }, null,
    { id: "evt_fixture_rebound" }, at + 1), { status: 409 });
  assert.deepEqual(store.order(orderId), settled);
  assert.equal(store.event("evt_fixture_rebound"), undefined);
  assert.equal(store.observeOrder(orderId, { ...paid, payment_intent: null }, null, null, at + 2).intent_id, intentId);
});

test("Stripe retrieval must return the exact checkout or refund reference requested", async () => {
  const id = "attempt-fixture";
  let returned = { object: "checkout.session", livemode: false, id: "cs_test_different", mode: "payment",
    client_reference_id: id, metadata: { checkout_attempt: id, order_id: orderId }, amount_total: 10,
    currency: "usd", status: "open", payment_status: "unpaid" };
  const provider = stripeTestProvider({ key: stripeKey, webhookSecret, siteUrl: "https://fixture.example",
    fetchImpl: async () => Response.json(returned) });
  await assert.rejects(provider.retrieveCheckout(sessionId, { checkout_id: id, order_id: orderId, amount_minor: 10, currency: "USD" }), { status: 502 });
  returned = { object: "refund", id: "re_different", amount: 10, currency: "usd", payment_intent: intentId,
    metadata: { payment_refund: id }, status: "succeeded" };
  await assert.rejects(provider.retrieveRefund("re_expected", { currency: "USD", intent_id: intentId }, { amount_minor: 10, request_id: id }), { status: 502 });
});


test("refund forwarding waits for the verified payment receipt to reach Commerce", async t => {
  const f = await fixture(t);
  const { integration, operator, request } = f.initial;
  assert.equal((await integration("checkout", { order_id: orderId })).status, 200);
  f.paid();
  f.failCallback();
  assert.equal((await request("/webhooks/stripe", signed(f.event("pay_before_refund")))).status, 200);
  const id = randomUUID();
  const issued = await (await operator("refunds", { order_id: orderId, request_id: id, amount_minor: 300 })).json();
  f.completeRefund(issued.provider_refund_id);
  const pending = await (await operator("reconcile-refund", { request_id: id })).json();
  assert.equal(pending.commerce_delivery, "pending");
  assert.equal(f.refundActions.length, 0);
  f.restoreCallback();
  const delivered = await (await operator("reconcile-refund", { request_id: id })).json();
  assert.equal(delivered.commerce_delivery, "delivered");
  assert.equal(f.refundActions.length, 1);
});
