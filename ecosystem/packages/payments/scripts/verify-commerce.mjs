import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createPaymentsServer } from "../src/server.mjs";

const root = process.env.COMMERCE_SOURCE;
if (!root) throw new Error("Set COMMERCE_SOURCE to the reviewed CMS Commerce server.mjs.");
const { createCommerceServer } = await import(pathToFileURL(resolve(root)).href);
const bootstrap = "cms_session_" + "a".repeat(64);
const buyer = "cms_session_" + "b".repeat(64);
const outgoing = "commerce-payment-fixture-" + "0".repeat(32);
const incoming = "payments-integration-fixture-" + "1".repeat(32);
const operator = "payments-operator-fixture-" + "2".repeat(32);
const stripeKey = "sk_test_fixture_only";
const stripeSecret = "whsec_offlineCommerceBridgeFixture";
const directory = await mkdtemp(join(tmpdir(), "p21-p22-composition-"));
const servers = [];
let clock = Date.now();

async function bind(server, close = () => new Promise((done) => server.close(done))) {
  servers.unshift(close);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return "http://127.0.0.1:" + server.address().port;
}
async function call(origin, path, bearer, body, expected = 200, extra = {}) {
  const response = await fetch(origin + path, {
    method: body ? "POST" : "GET",
    headers: { ...(bearer && { authorization: "Bearer " + bearer }), ...(body && { "content-type": "application/json" }), ...extra },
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
  return { body, signature: "t=" + timestamp + ",v1=" + createHmac("sha256", stripeSecret).update(timestamp + "." + body).digest("hex") };
}

try {
  const cms = await bind(createServer((req, res) => {
    let data;
    if (req.url === "/v1/extensions/catalog") data = { plugins: [{ status: "active", manifest: { key: "commerce" } }] };
    if (req.url === "/v1/auth/me") {
      const session = req.headers["x-cms-session"];
      if ([buyer, bootstrap].includes(session)) data = {
        authenticated: true,
        user: { id: session === bootstrap ? 1 : 2, status: "active", permissions: session === bootstrap ? ["admin.settings"] : [] },
      };
    }
    if (req.url === "/v1/entries/by-slug/product/sample-item") data = {
      status: "published", content_type_key: "product", slug: "sample-item", title: "Fixture item",
      meta_json: JSON.stringify({
        commerce: { schema: "kujo.cms.commerce.product/v1", currency: "USD", kind: "physical",
          variants: [{ sku: "sample-variant", label: "Default", price_minor: 1000 }] },
      }),
    };
    res.writeHead(data ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: Boolean(data), data }));
  }));
  const commerceServer = createCommerceServer({
    cmsOrigin: cms, databasePath: join(directory, "commerce.sqlite"), paymentsBearer: outgoing, now: () => clock,
  });
  const commerce = await bind(commerceServer);
  const fixtures = new Map();
  const payments = createPaymentsServer({
    siteUrl: "https://payments.example.test", databasePath: join(directory, "payments.sqlite"),
    stripeKey, webhookSecret: stripeSecret, commerceOrigin: commerce, commerceBearer: outgoing,
    integrationBearer: incoming, adminBearer: operator,
    stripeFetch: async (address, options) => {
      const target = new URL(address);
      assert.equal(target.origin, "https://api.stripe.com");
      assert.equal(options.headers.authorization, "Bearer " + stripeKey);
      if (target.pathname === "/v1/checkout/sessions" && options.method === "POST") {
        assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), "1000");
        const id = "cs_test_fixture" + fixtures.size;
        const attempt = options.body.get("client_reference_id");
        const item = {
          object: "checkout.session", livemode: false, id, mode: "payment",
          status: "open", payment_status: "unpaid", payment_intent: null, amount_total: 1000, currency: "usd",
          client_reference_id: attempt, url: "https://checkout.stripe.com/c/pay/" + id,
          metadata: { checkout_attempt: attempt, order_id: options.body.get("metadata[order_id]") },
        };
        fixtures.set(item.id, item);
        return Response.json(item);
      }
      const id = target.pathname.split("/").at(-1);
      if (options.method === "GET" && fixtures.has(id)) return Response.json(fixtures.get(id));
      throw new Error("The fixture will not send any Stripe request.");
    },
  });
  const connector = await bind(payments.server, () => payments.close());
  await call(commerce, "/v1/admin/stock", bootstrap, { sku: "sample-variant", available: 2, version: 0 });
  for (const isLate of [false, true]) {
    const order = await call(commerce, "/v1/orders", buyer, {
      request_id: randomUUID(), items: [{ product: "sample-item", sku: "sample-variant", quantity: 1 }],
    }, 201);
    const opened = await call(connector, "/v1/integrations/checkout", incoming, { order_id: order.id });
    assert.equal(opened.status, "open");
    if (isLate) clock += 31 * 60 * 1000;
    const session = fixtures.get(opened.provider_session_id);
    Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: "pi_fixture_" + opened.provider_session_id, url: null });
    const event = sign(session);
    await call(connector, "/webhooks/stripe", null, event.body, 200, { "stripe-signature": event.signature });
    await call(connector, "/webhooks/stripe", null, event.body, 200, { "stripe-signature": event.signature });
    const settled = await call(commerce, "/v1/integrations/orders/" + order.id, outgoing);
    assert.equal(settled.status, isLate ? "payment_review" : "paid");
    const receipt = await call(connector, "/v1/integrations/orders/" + order.id, incoming);
    assert.equal(receipt.commerce_delivery, settled.status);
  }
  console.log("Real Commerce and Payments services settled one held order and held one late payment for review using local Stripe protocol fixtures.");
} finally {
  await Promise.all(servers.map((close) => close()));
  await rm(directory, { recursive: true, force: true });
}
