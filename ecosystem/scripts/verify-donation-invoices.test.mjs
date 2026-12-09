import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { fixtureCms, install, patch } from "../blueprints/fixture.mjs";
import campaignSource from "../packages/donations/fixtures/campaigns.json" with { type: "json" };

async function extracted(environment, fallback) {
  const path = process.env[environment];
  return path ? import(pathToFileURL(join(path, "src/server.mjs"))) : import(fallback);
}

async function reservePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

const secret = () => randomBytes(32).toString("hex");

test("P29 reconciles durable monthly test invoices through native CMS-installed Donations and Payments", { timeout: 45000 }, async t => {
  const { env, base, request, scratch } = await fixtureCms(t);
  const [{ createDonationsServer }, { createPaymentsServer }] = await Promise.all([
    extracted("B09_DONATIONS_ARCHIVE_DIR", "../packages/donations/src/server.mjs"),
    extracted("B09_PAYMENTS_ARCHIVE_DIR", "../packages/payments/src/server.mjs"),
  ]);
  const donorPort = await reservePort();
  const paymentPort = await reservePort();
  const donorOrigin = "http://127.0.0.1:" + donorPort;
  const paymentOrigin = "http://127.0.0.1:" + paymentPort;
  const sessionsUrl = "/v1/checkout/sessions";
  const checkoutBearer = secret();
  const settlementBearer = secret();
  const adminBearer = secret();
  const webhookSecret = "whsec_local_donation_invoices";
  const donor = { request_id: randomUUID(), receipt_secret: secret(), amount_minor: 1500, donor_name: "Fictional monthly donor", website: "", interval: "month" };
  const subscriptionId = "sub_fixture_donor1";
  const itemId = "si_fixture_donor1";
  const sessionId = "cs_test_recurring_donation";
  const price = { id: "price_fixture_donor1", unit_amount: 1500, currency: "usd", livemode: false, billing_scheme: "per_unit",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
  const invoices = new Map();
  let createCount = 0;
  let session;
  let subscription;
  let receiverAvailable = true;
  const stripeFetch = async (address, options) => {
    const url = new URL(address);
    assert.equal(url.origin, "https://api.stripe.com");
    if (url.pathname === sessionsUrl && options.method === "POST") {
      createCount++;
      const params = options.body;
      const reference = params.get("client_reference_id");
      assert.equal(params.get("mode"), "subscription");
      assert.equal(params.get("metadata[donation_attempt]"), reference);
      assert.equal(params.get("subscription_data[metadata][donation_attempt]"), reference);
      assert.equal(params.get("line_items[0][price_data][recurring][interval]"), "month");
      assert.equal(params.get("line_items[0][price_data][unit_amount]"), "1500");
      assert.equal(params.get("line_items[0][price_data][currency]"), "usd");
      assert.equal(params.get("success_url"), donorOrigin + "/checkout/return");
      assert.ok(!params.toString().includes("Fictional"));
      subscription = { id: subscriptionId, object: "subscription", livemode: false, collection_method: "charge_automatically",
        metadata: { donation_attempt: reference }, items: { has_more: false, data: [{ id: itemId, quantity: 1, price }] } };
      session = { id: sessionId, object: "checkout.session", mode: "subscription", livemode: false,
        amount_total: 1500, currency: "usd", client_reference_id: reference, metadata: { donation_attempt: reference },
        status: "open", url: "https://checkout.stripe.com/c/pay/" + sessionId };
      return Response.json(session);
    }
    if (url.pathname === sessionsUrl + "/" + sessionId) return Response.json(session);
    if (url.pathname === "/v1/subscriptions/" + subscriptionId) return Response.json(subscription);
    if (url.pathname.startsWith("/v1/invoices/") && invoices.has(url.pathname.split("/").at(-1))) {
      assert.equal(url.searchParams.get("expand[]"), "payments");
      return Response.json(invoices.get(url.pathname.split("/").at(-1)));
    }
    assert.fail("Unexpected provider request: " + address);
  };

  function addInvoice(key, start, end) {
    const id = "in_" + key;
    const row = {
      id, object: "invoice", livemode: false, parent: { subscription_details: { subscription: subscriptionId } },
      status: "paid", collection_method: "charge_automatically", billing_reason: "subscription_cycle",
      currency: "usd", amount_paid: 1500, amount_remaining: 0, status_transitions: { paid_at: start + 3 },
      lines: { has_more: false, data: [{ amount: 1500, currency: "usd", quantity: 1, period: { start, end },
        parent: { subscription_item_details: { subscription_item: itemId, proration: false } },
        pricing: { price_details: { price: price.id } } }] },
      payments: { has_more: false, data: [{ object: "invoice_payment", livemode: false, invoice: id, status: "paid",
        currency: "usd", amount_paid: 1500, payment: { type: "payment_intent", payment_intent: "pi_" + key } }] },
    };
    invoices.set(id, row);
    return row;
  }
  let donations;
  let payments;
  async function start() {
    donations = createDonationsServer({ siteUrl: donorOrigin, campaignSource: [{ ...campaignSource[0], monthly_minor: 1500 }],
      databasePath: join(scratch, "donations-recurring.sqlite"), paymentsOrigin: paymentOrigin,
      checkoutBearer, settlementBearer, adminBearer: secret() });
    payments = createPaymentsServer({ siteUrl: donorOrigin, stripeKey: "sk_test_local_donation_invoices", webhookSecret,
      commerceOrigin: donorOrigin, commerceBearer: settlementBearer, integrationBearer: checkoutBearer, adminBearer,
      databasePath: join(scratch, "payments-recurring.sqlite"), stripeFetch, acceptRecurringDonations: true,
      commerceFetch: (url, options) => receiverAvailable || !url.endsWith("/donation-invoices") ?
        fetch(url, { ...options, headers: { ...options.headers, connection: "close" } }) : Response.json({}, { status: 503 }) });
    donations.server.listen(donorPort, "127.0.0.1");
    payments.server.listen(paymentPort, "127.0.0.1");
    await Promise.all([once(donations.server, "listening"), once(payments.server, "listening")]);
  }
  async function close() {
    await Promise.all([donations?.close(), payments?.close()]);
  }
  await start();
  t.after(close);
  for (const name of ["donations", "payments"]) {
    const receipt = await install(env, name, name, "plugin");
    const plugin = (await request("/v1/plugins")).items.find(row => row.plugin_key === name);
    await patch(base, env, "/v1/plugins/" + receipt.extension.id, {
      status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: name === "donations" ? donorOrigin : paymentOrigin } },
    });
  }

  async function call(origin, path, { body, token, signature, expected = 200 } = {}) {
    const response = await fetch(origin + path, { redirect: "error", method: body === undefined ? "GET" : "POST",
      headers: { connection: "close", ...(body !== undefined && { "content-type": "application/json" }), ...(token && { authorization: "Bearer " + token }),
        ...(signature && { "stripe-signature": signature }) },
      ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }) })
      .catch(error => { throw new Error("Fixture request failed for " + path, { cause: error }); });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  function webhook(row, eventId, expected = 200, signed = true) {
    const body = JSON.stringify({ id: "evt_" + eventId, type: "invoice.paid", livemode: false,
      data: { object: { id: row.id, object: "invoice", amount_paid: 99999999 } } });
    const stamp = Math.floor(Date.now() / 1000);
    const signature = signed ? "t=" + stamp + ",v1=" + createHmac("sha256", webhookSecret).update(stamp + "." + body).digest("hex") : null;
    return call(paymentOrigin, "/webhooks/stripe", { body, signature, expected });
  }
  const campaign = "/v1/campaigns/community-garden";
  const receiptPath = "/v1/contributions/" + donor.request_id;
  const progress = () => call(donorOrigin, campaign);
  const receipt = () => call(donorOrigin, receiptPath, { token: donor.receipt_secret });
  const landing = await fetch(donorOrigin + "/campaigns/community-garden");
  assert.match(await landing.text(), /Monthly.*15\.00/u);
  await call(donorOrigin, campaign + "/contribute", { body: { ...donor, amount_minor: 1501 }, expected: 400 });
  const held = await call(donorOrigin, campaign + "/contribute", { body: donor });
  assert.equal(held.interval, "month");
  assert.equal(held.checkout_url, session.url);
  assert.equal(held.status, "held");
  assert.equal((await call(donorOrigin, campaign + "/contribute", { body: donor })).checkout_url, held.checkout_url);
  assert.equal(createCount, 1);
  await call(paymentOrigin, "/v1/integrations/checkout", { token: checkoutBearer, body: { order_id: donor.request_id }, expected: 409 });
  await call(donorOrigin, receiptPath, { token: secret(), expected: 404 });
  await call(donorOrigin, "/v1/integrations/donation-invoices", { token: checkoutBearer, body: {}, expected: 401 });

  const startOfMonth = Math.floor(Date.now() / 1000) - 61 * 86400;
  const nextMonth = startOfMonth + 30 * 86400;
  const later = addInvoice("fixture_month2", nextMonth, nextMonth + 31 * 86400);
  const earlier = addInvoice("fixture_month1", startOfMonth, nextMonth);
  earlier.billing_reason = "subscription_create";
  await webhook(earlier, "unsigned", 401, false);
  await webhook(earlier, "unbound_checkout", 409);
  assert.equal((await progress()).confirmed_minor, 0);
  Object.assign(session, { status: "complete", subscription: subscriptionId, url: null });
  later.amount_paid = 1499;
  await webhook(later, "wrong_amount", 409);
  later.amount_paid = 1500;
  receiverAvailable = false;
  await webhook(later, "outbox_delivery", 502);
  assert.equal((await progress()).confirmed_minor, 0);
  await close();
  receiverAvailable = true;
  await start();

  // The already verified invoice delivers after restart with its original identity.
  invoices.delete(later.id);
  const recovered = await call(paymentOrigin, "/v1/admin/reconcile-donation-invoice", { token: adminBearer, body: { invoice_id: later.id } });
  assert.equal(recovered.invoice_id, later.id);
  assert.equal((await progress()).confirmed_minor, 1500);
  await webhook(earlier, "earlier_period");
  const replay = await webhook(earlier, "different_webhook_same_invoice");
  assert.equal(replay.replay, true);
  const overlap = addInvoice("overlapping_period", startOfMonth + 1, nextMonth + 1);
  await webhook(overlap, "overlapping_period", 409);
  const result = await progress();
  assert.equal(result.confirmed_count, 2);
  assert.equal(result.confirmed_minor, 3000);
  assert.doesNotMatch(JSON.stringify(result), /Fictional monthly donor|in_fixture/u);
  const history = await receipt();
  assert.equal(history.status, "paid");
  assert.equal(history.donor_name, donor.donor_name);
  assert.deepEqual(history.invoices.map(row => row.invoice_id), [later.id, earlier.id]);
});
