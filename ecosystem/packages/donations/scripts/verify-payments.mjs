import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createDonationsServer } from "../src/server.mjs";

const path = process.env.PAYMENTS_SOURCE;
if (!path) throw new Error("Set PAYMENTS_SOURCE to a tested Payments src/server.mjs with its locked dependencies installed.");
const { createPaymentsServer } = await import(pathToFileURL(resolve(path)).href);
const campaignSource = JSON.parse(await readFile(new URL("../fixtures/campaigns.json", import.meta.url), "utf8"));
const bearer = () => randomBytes(32).toString("hex");
const checkoutBearer = bearer();
const settlementBearer = bearer();
const stripeKey = "sk_test_fixture_only";
const webhookSecret = "whsec_test_fixture_only";
const directory = await mkdtemp(join(tmpdir(), "kujo-donation-payments-"));
const local = "127.0.0.1";
let clock = Date.now();

async function bind(server, port = 0) {
  await new Promise((done) => server.listen(port, local, done));
  return "http://" + local + ":" + server.address().port;
}
const reserved = createServer();
const paymentsOrigin = await bind(reserved);
const paymentsPort = reserved.address().port;
await new Promise((done) => reserved.close(done));

async function call(origin, path, { body, headers = {}, expected = 200 } = {}) {
  const response = await fetch(origin + path, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(5000),
    headers: { ...headers, ...(body && { "content-type": "application/json" }) },
    body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}
function sign(session) {
  const body = JSON.stringify({ livemode: false, id: "evt_fixture" + session.client_reference_id.replaceAll("-", ""),
    type: "checkout.session.completed", data: { object: { object: "checkout.session", id: session.id, client_reference_id: session.client_reference_id } } });
  const timestamp = Math.floor(Date.now() / 1000);
  return { body, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + createHmac("sha256", webhookSecret).update(timestamp + "." + body).digest("hex") } };
}
const origin = "https://sandbox-donations.example.test";
const donations = createDonationsServer({
  siteUrl: origin, campaignSource, databasePath: join(directory, "donations.sqlite"), paymentsOrigin,
  checkoutBearer, settlementBearer, adminBearer: bearer(), now: () => clock,
});
let payments;
try {
  const donationOrigin = await bind(donations.server);
  const fixtures = new Map();
  payments = createPaymentsServer({
    siteUrl: origin, databasePath: join(directory, "payments.sqlite"), stripeKey, webhookSecret,
    commerceOrigin: donationOrigin, commerceBearer: settlementBearer, integrationBearer: checkoutBearer, adminBearer: bearer(),
    stripeFetch: async (address, options) => {
      const target = new URL(address);
      assert.equal(target.origin, "https://api.stripe.com");
      assert.equal(options.headers.authorization, "Bearer " + stripeKey);
      if (target.pathname === "/v1/checkout/sessions" && options.method === "POST") {
        assert.equal(options.body.get("success_url"), origin + "/checkout/return");
        assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), "1234");
        assert.ok(!options.body.toString().includes("Private"));
        const id = "cs_test_donation" + fixtures.size;
        const attempt = options.body.get("client_reference_id");
        const item = {
          object: "checkout.session", livemode: false, id, mode: "payment",
          status: "open", payment_status: "unpaid", payment_intent: null, amount_total: 1234, currency: "usd",
          client_reference_id: attempt, url: "https://checkout.stripe.com/c/pay/" + id,
          metadata: { checkout_attempt: attempt, order_id: options.body.get("metadata[order_id]") },
        };
        fixtures.set(id, item);
        return Response.json(item);
      }
      const id = target.pathname.split("/").at(-1);
      if (options.method === "GET" && fixtures.has(id)) return Response.json(fixtures.get(id));
      throw new Error("This fixture will never send a Stripe network request.");
    },
  });
  await bind(payments.server, paymentsPort);
  const campaign = "/v1/campaigns/community-garden";
  for (const isLate of [false, true]) {
    const donor = { request_id: randomUUID(), receipt_secret: bearer(), amount_minor: 1234, donor_name: "Private Fixture", website: "" };
    const opened = await call(donationOrigin, campaign + "/contribute", { body: donor });
    assert.equal(opened.status, "held");
    assert.equal((await call(donationOrigin, campaign)).confirmed_minor, isLate ? 1234 : 0);
    if (isLate) clock += 31 * 60 * 1000;
    const session = fixtures.get(opened.checkout_url.split("/").at(-1));
    Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: "pi_fixture_" + session.id, url: null });
    const event = sign(session);
    await call(paymentsOrigin, "/webhooks/stripe", { body: event.body, expected: 401 });
    await call(paymentsOrigin, "/webhooks/stripe", event);
    await call(paymentsOrigin, "/webhooks/stripe", event);
    const settled = await call(donationOrigin, "/v1/contributions/" + donor.request_id, {
      headers: { authorization: "Bearer " + donor.receipt_secret },
    });
    assert.equal(settled.status, isLate ? "payment_review" : "paid");
    assert.equal(settled.donor_name, "Private Fixture");
    assert.equal((await call(donationOrigin, campaign)).confirmed_minor, 1234);
  }
  console.log("Donations and Payments verified sandbox checkout, signed settlement, private receipt, replay and late-payment review with a local Stripe protocol fixture.");
} finally {
  await Promise.all([donations.close(), payments?.close()]);
  await rm(directory, { recursive: true, force: true });
}
