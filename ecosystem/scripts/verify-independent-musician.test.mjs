import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createPaymentsServer } from "../packages/payments/src/server.mjs";
import { createDownloadsServer } from "../packages/digital-downloads/src/server.mjs";
import downloadFiles from "../packages/digital-downloads/examples/files.json" with { type: "json" };
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";
import { createCommerceServer } from "../packages/commerce/src/server.mjs";
import { theme } from "../packages/backstage-theme/app/theme.mjs";
import { kit } from "../packages/backstage-theme/kit.mjs";

const site = "https://music.example";
const eventsBearer = "music-fixture-events-status-only";
const mailBearer = "music-fixture-newsletter-status-only";
const paymentsBearer = "music-fixture-commerce-payments-only";

test("B05 connects its site checkout to buyer-owned receipts, downloads, and refunds", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const archive = process.env.B05_BLUEPRINT_ARCHIVE_DIR;
  const { createCheckoutGateway } = archive
    ? await import(pathToFileURL(join(archive, "runtime/checkout-gateway.mjs")).href) : await import("../blueprints/checkout-gateway.mjs");
  const source = archive ?? join(repository, "ecosystem/blueprints/independent-musician");
  const input = await loadBlueprint(join(source, "blueprint.json"));
  const downloadLinks = JSON.parse(await readFile(join(source, "download-links.example.json"), "utf8"));
  const backstage = await install(env, "backstage", "backstage-theme", "theme");
  await patch(base, env, "/v1/themes/" + backstage.extension.id, {
    status: "active", config: { package_manifest: backstage.manifest, package: backstage.package,
      storage: backstage.storage, settings: { ...backstage.manifest.defaults, ...input.value.theme.settings } },
  });
  const mail = [];
  const services = {
    events: await listen(t, createEventsServer({ cmsOrigin: base, statusBearer: eventsBearer, databasePath: join(scratch, "events.sqlite") })),
    newsletter: await listen(t, createNewsletterServer({ cmsOrigin: base, publicOrigin: site,
      adminBearer: mailBearer, linkSecret: "mothline-newsletter-fixture-projection", databasePath: ":memory:", workerSeconds: 0,
      deliver: async message => { mail.push(message); return { id: "mothline-fixture-" + mail.length }; },
    })),
    commerce: await listen(t, createCommerceServer({ cmsOrigin: base, databasePath: join(scratch, "commerce.sqlite"), paymentsBearer })),
  };
  const tmpFiles = join(scratch, "private-files");
  await mkdir(tmpFiles, { mode: 0o700 });
  const bookletBytes = await readFile(new URL("../packages/digital-downloads/examples/session-booklet.txt", import.meta.url));
  await writeFile(join(tmpFiles, "session-booklet.txt"), bookletBytes, { mode: 0o600 });
  services.digital_downloads = await listen(t, createDownloadsServer({
    cmsOrigin: base, commerceOrigin: services.commerce, root: tmpFiles, files: downloadFiles,
  }));
  const paymentIntegration = randomBytes(32).toString("hex");
  const stripeSigning = "whsec_music_fixture_only";
  const paymentAdmin = randomBytes(32).toString("hex");
  const refunds = new Map();
  let loseRefundAcknowledgement = false;
  let paymentSession;
  const payments = createPaymentsServer({
    siteUrl: site, stripeKey: "sk_test_fixture_only", webhookSecret: stripeSigning,
    commerceOrigin: services.commerce, commerceBearer: paymentsBearer, integrationBearer: paymentIntegration,
    adminBearer: paymentAdmin, databasePath: join(scratch, "payments.sqlite"),
    commerceFetch: async (url, options) => {
      const response = await fetch(url, options);
      if (loseRefundAcknowledgement && new URL(url).pathname === "/v1/integrations/refunds") {
        assert.equal(response.status, 200);
        await response.body.cancel();
        loseRefundAcknowledgement = false;
        return new Response(null, { status: 503 });
      }
      return response;
    },
    stripeFetch: async (url, options) => {
      const path = new URL(url);
      assert.equal(path.origin, "https://api.stripe.com");
      if (path.pathname === "/v1/checkout/sessions" && options.method === "POST") {
        const id = "cs_test_booklet_checkout";
        const attempt = options.body.get("client_reference_id");
        assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), "1200");
        for (const field of ["success_url", "cancel_url"]) assert.equal(options.body.get(field), site + "/checkout/return");
        paymentSession = { object: "checkout.session", livemode: false, id, mode: "payment", status: "open",
          payment_status: "unpaid", payment_intent: null, amount_total: 1200, currency: "usd", client_reference_id: attempt,
          url: "https://checkout.stripe.com/c/pay/" + id, metadata: {
            checkout_attempt: attempt, order_id: options.body.get("metadata[order_id]"),
          },
        };
        return Response.json(paymentSession);
      }
      if (path.pathname === "/v1/refunds" && options.method === "POST") {
        const requestId = options.body.get("metadata[payment_refund]");
        const id = "re_booklet_fixture_" + requestId.replaceAll("-", "");
        assert.equal(options.headers["idempotency-key"], "kujo-refund-" + requestId);
        assert.equal(options.body.get("payment_intent"), paymentSession.payment_intent);
        const record = { object: "refund", id, status: "pending", amount: Number(options.body.get("amount")),
          currency: "usd", payment_intent: paymentSession.payment_intent, metadata: { payment_refund: requestId } };
        refunds.set(id, record);
        return Response.json(record);
      }
      if (path.pathname.startsWith("/v1/refunds/") && options.method === "GET") {
        return Response.json(refunds.get(path.pathname.split("/").at(-1)));
      }
      if (options.method === "GET" && path.pathname.endsWith("/" + paymentSession?.id)) return Response.json(paymentSession);
      throw new Error("Stripe is a local protocol fixture");
    },
  });
  services.payments = await listen(t, payments.server);
  t.after(() => payments.close());
  const keys = input.value.plugins.filter(plugin => plugin.required);
  await Promise.all(keys.map(plugin => install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const plugin of keys) {
    const record = records.find(row => row.plugin_key === plugin.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[plugin.key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[plugin.key] } } }),
    });
  }
  const imported = await applyBlueprint(input, request, env);
  assert.equal(imported.blocked, false, JSON.stringify(imported));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/backstage-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username,
      email: username + "@example.test", status: "active", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const admin = await actor("ensemble-operator", "super_admin");
  const buyer = await actor("ensemble-customer", "subscriber");
  const unrelated = await actor("ensemble-unrelated", "subscriber");
  const buyerCookie = randomBytes(16).toString("hex");
  const otherCookie = randomBytes(16).toString("hex");
  const gateway = await listen(t, createCheckoutGateway({ siteOrigin: site, theme: front, commerce: services.commerce,
    pricingMode: "simple", payments: services.payments, paymentsBearer: paymentIntegration, downloads: services.digital_downloads, downloadLinks,
    authenticate: req => req.headers.cookie === "site_session=" + buyerCookie ? buyer
      : req.headers.cookie === "site_session=" + otherCookie ? unrelated : null,
    routes: [
    { path: "/events/signal-house-session", targetPath: "/events/signal-house-session", service: services.events, methods: ["GET"] },
    { path: "/newsletter/subscribe", targetPath: "/subscribe", service: services.newsletter, methods: ["GET", "POST"] },
  ] }));
  async function page(path, content) {
    const response = await fetch(gateway + path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), content);
  }
  await page("/", /Mothline Ensemble/u);
  await page("/music", /The Smokestack EP/u);
  await page("/tour", /href="\/events\/signal-house-session"/u);
  await page("/events/signal-house-session", /Signal House listening session/u);
  await page("/merch", /Smokestack session booklet/u);
  await page("/product/smokestack-booklet", /href="\/checkout\?product=smokestack-booklet&amp;sku=smokestack-booklet"/u);
  await page("/checkout?product=smokestack-booklet&sku=smokestack-booklet", /data-checkout-mode="simple"/u);
  await page("/checkout?product=smokestack-booklet&sku=smokestack-booklet", /href="\/checkout\/orders">Order history/u);
  await page("/newsletter/subscribe", /Send confirmation/u);
  const products = await fetch(services.commerce + "/v1/products");
  assert.equal(products.status, 200);
  const { products: [booklet] } = await products.json();
  assert.equal(booklet.kind, "digital");
  assert.equal(booklet.variants[0].price_minor, 1200);
  const signedUp = await fetch(gateway + "/newsletter/subscribe", {
    method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "music-fixture@example.test", segment: "general", consent: true }),
  });
  assert.equal(signedUp.status, 202);
  await signedUp.body.cancel();
  const stock = await fetch(services.commerce + "/v1/admin/stock", {
    method: "POST", headers: { Authorization: "Bearer " + admin, "Content-Type": "application/json" },
    body: JSON.stringify({ sku: "smokestack-booklet", available: 2, version: 0 }),
  });
  assert.equal(stock.status, 200, await stock.text());
  const cart = { request_id: randomUUID(), items: [{ product: "smokestack-booklet", sku: "smokestack-booklet", quantity: 1 }] };
  async function checkout(path, document) {
    const response = await fetch(gateway + path, { method: "POST", body: JSON.stringify(document),
      headers: { Origin: site, Cookie: "site_session=" + buyerCookie, "Content-Type": "application/json" },
    });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  }
  const quote = await checkout("/checkout/quote", cart);
  const opened = await checkout("/checkout/order", { ...cart, quote: quote.quote });
  assert.equal(opened.order_id, cart.request_id);
  const browse = (path, cookie) => fetch(gateway + path, { headers: cookie ? { Cookie: "site_session=" + cookie } : {} });
  const guestReturn = await browse("/checkout/return?status=paid");
  assert.equal(guestReturn.status, 200);
  assert.match(await guestReturn.text(), /Sign in through your site account/u);
  const returned = await browse("/checkout/return", buyerCookie);
  assert.equal(returned.status, 200);
  const history = await returned.text();
  assert.match(history, /Awaiting confirmed payment/u);
  const receiptPath = /href="(\/checkout\/orders\/[a-f0-9-]{36})"/u.exec(history)?.[1];
  assert.ok(receiptPath, "The return page links to the buyer's order without a supplied reference");
  const fakePaid = await browse("/checkout/return?paid=1&order_id=wrong-order", buyerCookie);
  assert.match(await fakePaid.text(), /Awaiting confirmed payment/u);
  const pending = await browse(receiptPath, buyerCookie);
  assert.equal(pending.status, 200);
  assert.equal(pending.headers.get("cache-control"), "private, no-store");
  assert.match(await pending.text(), /Awaiting confirmed payment(?![\s\S]*href="\/downloads\/)/u);
  const outsiderReceipt = await browse(receiptPath, otherCookie);
  assert.equal(outsiderReceipt.status, 404);
  assert.ok(!(await outsiderReceipt.text()).includes("booklet"));
  const outsiderHistory = await browse("/checkout/return?order_id=" + cart.request_id, otherCookie);
  assert.match(await outsiderHistory.text(), /No orders found for this account/u);
  const guestReceipt = await browse(receiptPath);
  assert.equal(guestReceipt.status, 401);
  await guestReceipt.body.cancel();
  Object.assign(paymentSession, { status: "complete", payment_status: "paid", payment_intent: "pi_fixture_music", url: null });
  const event = JSON.stringify({ id: "evt_music_fixture_signed", livemode: false, type: "checkout.session.completed",
    data: { object: { ...paymentSession } },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", stripeSigning).update(timestamp + "." + event).digest("hex");
  const delivered = await fetch(services.payments + "/webhooks/stripe", { method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": "t=" + timestamp + ",v1=" + signature }, body: event,
  });
  assert.equal(delivered.status, 200, await delivered.text());
  const cancelledReturn = await browse("/checkout/return?status=canceled", buyerCookie);
  assert.match(await cancelledReturn.text(), /Payment recorded/u);
  const paid = await browse(receiptPath, buyerCookie);
  assert.equal(paid.status, 200);
  const paidHtml = await paid.text();
  assert.match(paidHtml, /Payment recorded/u);
  assert.match(paidHtml, /Download the Smokestack session booklet/u);
  const downloadPath = /href="(\/downloads\/[a-f0-9-]{36}\/session-booklet)"/u.exec(paidHtml)?.[1];
  assert.ok(downloadPath, "The confirmed receipt links to the private file without a query credential");
  const forbidden = await browse(downloadPath, otherCookie);
  assert.equal(forbidden.status, 404);
  await forbidden.body.cancel();
  const allowed = await browse(downloadPath, buyerCookie);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), bookletBytes);
  async function refund(path, payload) {
    const response = await fetch(services.payments + "/v1/admin/" + path, {
      method: "POST", headers: { Authorization: "Bearer " + paymentAdmin, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  }
  const partial = { order_id: cart.request_id, request_id: randomUUID(), amount_minor: 300 };
  const remainder = { order_id: cart.request_id, request_id: randomUUID(), amount_minor: 900 };
  const firstRefund = await refund("refunds", partial);
  const secondRefund = await refund("refunds", remainder);
  assert.equal(firstRefund.status, "pending");
  assert.equal(secondRefund.status, "pending");
  refunds.get(secondRefund.provider_refund_id).status = "succeeded";
  loseRefundAcknowledgement = true;
  const early = await refund("reconcile-refund", { request_id: remainder.request_id });
  assert.equal(early.commerce_delivery, "pending");
  assert.equal((await refund("refunds", remainder)).commerce_delivery, "delivered");
  const partialReceipt = await browse(receiptPath, buyerCookie);
  assert.match(await partialReceipt.text(), /Refunded: \$9\.00\.[\s\S]*Download the Smokestack session booklet/u);
  const eligibleAfterPartial = await browse(downloadPath, buyerCookie);
  assert.equal(eligibleAfterPartial.status, 200);
  assert.deepEqual(Buffer.from(await eligibleAfterPartial.arrayBuffer()), bookletBytes);
  refunds.get(firstRefund.provider_refund_id).status = "succeeded";
  assert.equal((await refund("reconcile-refund", { request_id: partial.request_id })).commerce_delivery, "delivered");
  const order = await fetch(services.commerce + "/v1/orders/" + cart.request_id, { headers: { Authorization: "Bearer " + buyer } });
  assert.equal((await order.json()).refunded_minor, 1200);
  const revokedReceipt = await browse(receiptPath, buyerCookie);
  const revokedHtml = await revokedReceipt.text();
  assert.match(revokedHtml, /Fully refunded/u);
  assert.ok(!revokedHtml.includes(downloadPath));
  const revoked = await browse(downloadPath, buyerCookie);
  assert.equal(revoked.status, 404);
  assert.equal(revoked.headers.get("content-disposition"), null);
  await revoked.body.cancel();
  const inventory = await fetch(services.commerce + "/v1/orders", { method: "POST",
    headers: { Authorization: "Bearer " + buyer, "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: randomUUID(), items: [{ ...cart.items[0], quantity: 2 }] }),
  });
  assert.equal(inventory.status, 409);
  await inventory.body.cancel();
});
