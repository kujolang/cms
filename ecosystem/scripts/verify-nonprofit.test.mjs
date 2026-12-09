import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";
import { createPrivacyServer } from "../packages/privacy-manager/src/server.mjs";
import { kit } from "../packages/cause-theme/kit.mjs";
import { theme } from "../packages/cause-theme/app/theme.mjs";
import policy from "../packages/privacy-manager/examples/policy.json" with { type: "json" };

const secret = () => randomBytes(32).toString("hex");

async function reservePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test("B09 routes its nonprofit, consent and verified private donation through one site", { timeout: 60_000 }, async t => {
  const [port, paymentPort] = await Promise.all([reservePort(), reservePort()]);
  const site = "http://127.0.0.1:" + port;
  const paymentOrigin = "http://127.0.0.1:" + paymentPort;
  const { base, request, env, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const archive = process.env.B09_BLUEPRINT_ARCHIVE_DIR;
  const { createNonprofitSite } = archive
    ? await import(pathToFileURL(join(archive, "runtime/nonprofit-site.mjs")).href) : await import("../blueprints/nonprofit-site.mjs");
  const [{ createDonationsServer }, { createPaymentsServer }] = await Promise.all([
    process.env.B09_DONATIONS_ARCHIVE_DIR ? import(pathToFileURL(join(process.env.B09_DONATIONS_ARCHIVE_DIR, "src/server.mjs")).href) :
      import("../packages/donations/src/server.mjs"),
    process.env.B09_PAYMENTS_ARCHIVE_DIR ? import(pathToFileURL(join(process.env.B09_PAYMENTS_ARCHIVE_DIR, "src/server.mjs")).href) :
      import("../packages/payments/src/server.mjs"),
  ]);
  const input = await loadBlueprint(archive ? join(archive, "blueprint.json") :
    join(repository, "ecosystem/blueprints/nonprofit-organization/blueprint.json"));
  const campaigns = JSON.parse(await readFile(join(archive ?? join(repository, "ecosystem/blueprints/nonprofit-organization"),
    "donations-campaigns.example.json"), "utf8"));
  const themeRelease = await install(env, "cause", "cause-theme", "theme");
  await patch(base, env, "/v1/themes/" + themeRelease.extension.id, {
    status: "active", config: { package_manifest: themeRelease.manifest, package: themeRelease.package, storage: themeRelease.storage,
      settings: { ...themeRelease.manifest.defaults, ...input.value.theme.settings } },
  });
  const checkoutBearer = secret();
  const settlementBearer = secret();
  const newsletterBearer = secret();
  const webhookSecret = "whsec_b09_nonprofit_fixture";
  const mail = [];
  const donations = createDonationsServer({
    siteUrl: site, campaignSource: campaigns, databasePath: join(scratch, "donations.sqlite"),
    paymentsOrigin: paymentOrigin, checkoutBearer, settlementBearer, adminBearer: secret(),
  });
  const services = {
    donations: await listen(t, donations.server),
    events: await listen(t, createEventsServer({
      cmsOrigin: base, statusBearer: secret(), databasePath: join(scratch, "events.sqlite"),
    })),
    newsletter: await listen(t, createNewsletterServer({
      cmsOrigin: base, publicOrigin: site, adminBearer: newsletterBearer, linkSecret: secret(),
      databasePath: ":memory:", workerSeconds: 0, deliver: async message => {
        mail.push(message);
        return "nonprofit-mail-fixture-" + mail.length;
      },
    })),
    privacy_manager: await listen(t, createPrivacyServer({
      cmsOrigin: base, statusBearer: secret(), retentionSecret: secret(), databasePath: join(scratch, "privacy.sqlite"),
    })),
    payments: paymentOrigin,
  };
  t.after(() => donations.close());
  const amount = 1234;
  const monthly = campaigns[0].monthly_minor;
  let providerSession;
  let monthlySession;
  const monthlyId = "sub_nonprofit_monthly";
  const itemId = "si_nonprofit_monthly";
  const priceId = "price_nonprofit_monthly";
  const invoiceId = "in_nonprofit_month1";
  const periodStart = Math.floor(Date.now() / 1000) - 5;
  let opened = 0;
  const payments = createPaymentsServer({
    siteUrl: site, databasePath: join(scratch, "payments.sqlite"), stripeKey: "sk_test_nonprofit_fixture", webhookSecret,
    commerceOrigin: services.donations, commerceBearer: settlementBearer, integrationBearer: checkoutBearer, adminBearer: secret(),
    acceptRecurringDonations: true,
    stripeFetch: async (address, options) => {
      const target = new URL(address);
      assert.equal(target.origin, "https://api.stripe.com");
      if (target.pathname === "/v1/checkout/sessions" && options.method === "POST") {
        assert.equal(options.body.get("success_url"), site + "/checkout/return");
        assert.equal(options.body.get("cancel_url"), site + "/checkout/return");
        assert.ok(!options.body.toString().includes("Private"));
        if (options.body.get("mode") === "subscription") {
          assert.equal(options.body.get("line_items[0][price_data][recurring][interval]"), "month");
          assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), String(monthly));
          const id = "cs_test_nonprofit_monthly";
          const attempt = options.body.get("client_reference_id");
          monthlySession = { object: "checkout.session", livemode: false, id, mode: "subscription", status: "open",
            amount_total: monthly, currency: "usd", client_reference_id: attempt, metadata: { donation_attempt: attempt },
            url: "https://checkout.stripe.com/c/pay/" + id };
          return Response.json(monthlySession);
        }
        assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), String(amount));
        opened += 1;
        const id = "cs_test_nonprofit_checkout";
        const attempt = options.body.get("client_reference_id");
        providerSession = { object: "checkout.session", livemode: false, id, mode: "payment", status: "open", payment_status: "unpaid",
          payment_intent: null, amount_total: amount, currency: "usd", client_reference_id: attempt,
          url: "https://checkout.stripe.com/c/pay/" + id, metadata: { checkout_attempt: attempt, order_id: options.body.get("metadata[order_id]") },
        };
        return Response.json(providerSession);
      }
      if (options.method === "GET" && target.pathname === "/v1/checkout/sessions/" + providerSession?.id) return Response.json(providerSession);
      if (options.method === "GET" && target.pathname === "/v1/checkout/sessions/" + monthlySession?.id) return Response.json(monthlySession);
      if (options.method === "GET" && target.pathname === "/v1/subscriptions/" + monthlyId) {
        return Response.json({ id: monthlyId, object: "subscription", livemode: false, collection_method: "charge_automatically",
          metadata: { donation_attempt: monthlySession.client_reference_id }, items: { has_more: false, data: [{ id: itemId, quantity: 1,
            price: { id: priceId, livemode: false, unit_amount: monthly, currency: "usd", billing_scheme: "per_unit",
              recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] } });
      }
      if (options.method === "GET" && target.pathname === "/v1/invoices/" + invoiceId) {
        return Response.json({ id: invoiceId, object: "invoice", livemode: false, status: "paid", currency: "usd",
          parent: { subscription_details: { subscription: monthlyId } }, collection_method: "charge_automatically",
          billing_reason: "subscription_create", amount_paid: monthly, amount_remaining: 0, status_transitions: { paid_at: periodStart + 1 },
          lines: { has_more: false, data: [{ amount: monthly, currency: "usd", quantity: 1,
            period: { start: periodStart, end: periodStart + 30 * 86400 }, pricing: { price_details: { price: priceId } },
            parent: { subscription_item_details: { subscription_item: itemId, proration: false } } }] },
          payments: { has_more: false, data: [{ object: "invoice_payment", livemode: false, invoice: invoiceId,
            status: "paid", amount_paid: monthly, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_nonprofit_month1" } }] } });
      }
      throw new Error("Only the local Stripe protocol fixture is used");
    },
  });
  payments.server.listen(paymentPort, "127.0.0.1");
  await once(payments.server, "listening");
  t.after(() => payments.close());

  const plugins = input.value.plugins.filter(item => item.required);
  await Promise.all(plugins.map(item => install(env, item.key, item.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const item of plugins) {
    const plugin = records.find(row => row.plugin_key === item.key);
    await patch(base, env, "/v1/plugins/" + plugin.id, {
      status: "active",
      ...(services[item.key] && { config: { ...JSON.parse(plugin.config_json), settings: { service_url: services[item.key] } } }),
    });
  }
  const first = await applyBlueprint(input, request, env);
  assert.equal(first.blocked, false, JSON.stringify(first));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);
  const frontend = await listen(t, kit.createThemeServer({
    root: new URL("../packages/cause-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const gateway = createNonprofitSite({ siteOrigin: site, theme: frontend, donations: services.donations, events: services.events,
    newsletter: services.newsletter, privacy: services.privacy_manager, campaigns: ["community-garden"], eventSlugs: ["community-garden-day"],
  });
  gateway.listen(port, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise(resolve => gateway.close(resolve)));

  async function browse(path, { host = site, token, body, headers = {}, expected = 200 } = {}) {
    const response = await fetch(host + path, { redirect: "manual", method: body ? "POST" : "GET",
      headers: { ...(body && { "content-type": "application/json" }), ...(token && { authorization: "Bearer " + token }), ...headers },
      ...(body && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(response.status, expected, text);
    return { value: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text, headers: response.headers };
  }
  const manager = await request("/v1/users", { payload: { username: "privacy-operator", role_key: "super_admin",
    email: "privacy-operator@example.test", display_name: "Fixture Policy Operator", status: "active", password_hash: secret(), password_salt: secret(),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: manager.id } })).session.token;
  await browse("/v1/policy", { host: services.privacy_manager, token, body: policy, expected: 201 });

  const landing = (await browse("/")).value;
  assert.match(landing, /Fresh Route Cooperative/u);
  const donate = /href="([^"]+)">Donate<\/a>/u.exec(landing)?.[1];
  assert.equal(donate, "/campaigns/community-garden");
  assert.match((await browse(donate)).value, /Community garden supplies/u);
  assert.match((await browse("/program/bike-pantry")).value, /Bike pantry delivery/u);
  assert.match((await browse("/events/community-garden-day")).value, /Community garden workday/u);
  assert.match((await browse("/privacy")).value, /Usage metrics/u);
  assert.equal((await browse("/v1/policy")).value.version, 1);

  assert.match((await browse("/newsletter/subscribe")).value, /Send confirmation/u);
  await browse("/newsletter/subscribe", { headers: { Origin: site }, body: {
    email: "neighborhood-reader@example.test", segment: "general", consent: true,
  }, expected: 202 });
  await browse("/v1/work", { host: services.newsletter, token: newsletterBearer, body: {} });
  assert.equal(mail.length, 1);
  const link = new URL(/https?:\/\/[^\s]+\/confirm\?token=[^\s]+/u.exec(mail[0].text)[0]);
  assert.equal(link.origin, site);
  assert.match((await browse(link.pathname + link.search)).value, /Confirm your subscription/u);
  await browse(link.pathname, { headers: { Origin: site }, body: { token: link.searchParams.get("token") } });
  assert.equal((await browse("/v1/subscribers", { host: services.newsletter, token: newsletterBearer })).value.subscribers[0].state, "active");

  const details = "/v1" + donate;
  const contribution = { request_id: randomUUID(), receipt_secret: secret(), amount_minor: amount, donor_name: "Private Fixture", website: "" };
  await browse(details + "/contribute", { headers: { Origin: "https://untrusted.example.test" }, body: contribution, expected: 403 });
  const held = (await browse(details + "/contribute", { headers: { Origin: site }, body: contribution })).value;
  assert.equal(held.status, "held");
  assert.equal(held.checkout_url, providerSession.url);
  assert.equal((await browse(details + "/contribute", { headers: { Origin: site }, body: contribution })).value.checkout_url, held.checkout_url);
  assert.equal(opened, 1);
  const receipt = "/v1/contributions/" + held.contribution_id;
  assert.match((await browse("/checkout/return?paid=1")).value, /Private contribution receipt/u);
  assert.equal((await browse(receipt, { token: contribution.receipt_secret })).value.status, "held");
  await browse(receipt, { expected: 404 });
  await browse(receipt, { token: secret(), expected: 404 });
  await browse(receipt, { token: contribution.receipt_secret, headers: { Origin: "https://untrusted.example.test" }, expected: 404 });
  await browse(receipt + "?token=" + contribution.receipt_secret, { expected: 404 });
  assert.equal((await browse(details)).value.confirmed_minor, 0);

  Object.assign(providerSession, { status: "complete", payment_status: "paid", payment_intent: "pi_nonprofit_fixture", url: null });
  const raw = JSON.stringify({ livemode: false, id: "evt_nonprofit_site_fixture", type: "checkout.session.completed",
    data: { object: { ...providerSession } },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret).update(timestamp + "." + raw).digest("hex");
  await browse("/webhooks/stripe", { host: paymentOrigin, body: raw, expected: 401 });
  const webhook = { host: paymentOrigin, body: raw, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + signature } };
  await browse("/webhooks/stripe", webhook);
  assert.equal((await browse("/webhooks/stripe", webhook)).value.replay, true);
  const settled = await browse(receipt, { token: contribution.receipt_secret });
  assert.equal(settled.value.status, "paid");
  assert.equal(settled.value.donor_name, "Private Fixture");
  assert.equal(settled.headers.get("cache-control"), "private, no-store");
  const progress = (await browse(details)).value;
  assert.equal(progress.confirmed_minor, amount);
  assert.ok(!JSON.stringify(progress).includes("Private Fixture"));
  assert.match((await browse(donate)).value, /USD\s*12\.34 in confirmed test contributions/u);

  assert.match((await browse(donate)).value, /Monthly.*15\.00/u);
  const agreement = { ...contribution, request_id: randomUUID(), receipt_secret: secret(), interval: "month", amount_minor: monthly };
  const monthlyHeld = (await browse(details + "/contribute", { headers: { Origin: site }, body: agreement })).value;
  assert.equal(monthlyHeld.interval, "month");
  assert.equal(monthlyHeld.checkout_url, monthlySession.url);
  const monthlyReceipt = "/v1/contributions/" + monthlyHeld.contribution_id;
  await browse(monthlyReceipt, { token: contribution.receipt_secret, expected: 404 });
  assert.equal((await browse(details)).value.confirmed_minor, amount);
  Object.assign(monthlySession, { status: "complete", subscription: monthlyId, url: null });
  const invoiceRaw = JSON.stringify({ id: "evt_nonprofit_month1", type: "invoice.paid", livemode: false,
    data: { object: { id: invoiceId, object: "invoice" } } });
  const invoiceSignature = createHmac("sha256", webhookSecret).update(timestamp + "." + invoiceRaw).digest("hex");
  await browse("/webhooks/stripe", { host: paymentOrigin, body: invoiceRaw,
    headers: { "stripe-signature": "t=" + timestamp + ",v1=" + invoiceSignature } });
  const monthlyPaid = (await browse(monthlyReceipt, { token: agreement.receipt_secret })).value;
  assert.equal(monthlyPaid.status, "paid");
  assert.deepEqual(monthlyPaid.invoices.map(invoice => invoice.invoice_id), [invoiceId]);
  assert.equal((await browse(details)).value.confirmed_minor, amount + monthly);
  assert.match((await browse(donate)).value, /USD\s*27\.34 in confirmed test contributions/u);
});
