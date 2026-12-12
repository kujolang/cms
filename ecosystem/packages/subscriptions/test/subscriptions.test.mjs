import { billingService } from "../src/service.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSubscriptionsServer } from "../src/server.mjs";
import { stripeBilling } from "../src/provider.mjs";
import { subscriptionStore } from "../src/store.mjs";
import { stripeFixture, stripeKey, webhookSecret, plans } from "../fixtures/stripe.mjs";

test("enrollment generations preserve legacy references and wait for durable revocation", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kujo-subscription-enrollment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "billing.sqlite");
  const anchor = randomUUID();
  const plan = plans[0];
  const now = Date.now();
  let store = subscriptionStore(file);
  try {
    store.attempt({ request_id: anchor, subject: 52, plan: plan.key }, now);
    assert.equal(store.enrollment(anchor).generation, 1);
    const value = { id: "sub_fixture_generation1", state: "active", canceling: false, plan, end: Math.floor(now / 1000) + 100 };
    store.observe(anchor, value, true);
    const ended = store.observe(anchor, { ...value, state: "canceled" }, false);
    const request = { subject: 52, plan: plan.key, generation: 2 };
    assert.throws(() => store.attemptEnrollment(anchor, request, now), { status: 409 });
    store.delivered(anchor, ended.revision);
    const renewed = store.attemptEnrollment(anchor, request, now);
    assert.equal(renewed.generation, 2);
    assert.notEqual(renewed.id, anchor);
    assert.equal(store.attemptEnrollment(anchor, request, now).id, renewed.id);
    assert.throws(() => store.attemptEnrollment(anchor, { ...request, subject: 53 }, now), { status: 409 });
    assert.throws(() => store.attemptEnrollment(anchor, { ...request, generation: 1 }, now), { status: 409 });
    assert.throws(() => store.attemptEnrollment(renewed.id, { ...request, generation: 1 }, now), { status: 409 });
    const expired = randomUUID();
    store.attempt({ request_id: expired, subject: 54, plan: plan.key }, now);
    store.saveCheckout(expired, { id: "cs_test_fixture_expired", status: "expired", url: null });
    store.saveCheckout(expired, { id: "cs_test_fixture_expired", status: "complete", url: null });
    assert.equal(store.observe(expired, value, true).provider_state, "checkout_expired");
    store.close();
    store = subscriptionStore(file);
    assert.equal(store.enrollment(anchor).id, renewed.id);
    assert.equal(store.observe(anchor, value, true).provider_state, "canceled");
    assert.equal(store.get(anchor).active_until, null);
  } finally { store.close(); }
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "kujo-subscription-tests-"));
  const id = randomUUID();
  const key = () => randomBytes(32).toString("hex");
  const adminBearer = key();
  const membershipsBearer = key();
  const membershipsOrigin = "http://127.0.0.1:4355";
  const stripe = stripeFixture(id);
  const delivered = [];
  let clock = Date.now();
  let unavailable = false;
  let app, origin;
  const options = {
    siteUrl: stripe.origin, plans, stripeKey, webhookSecret, adminBearer, membershipsOrigin, membershipsBearer,
    databasePath: join(dir, "subscriptions.sqlite"), now: () => clock, stripeFetch: stripe.fetchImpl,
    membershipsFetch: async (url, request) => {
      assert.equal(url, membershipsOrigin + "/v1/integrations/subscriptions/" + id);
      assert.equal(request.method, "PUT");
      assert.equal(request.headers.authorization, "Bearer " + membershipsBearer);
      if (unavailable) return new Response(null, { status: 503 });
      const body = JSON.parse(request.body);
      delivered.push(body);
      return Response.json({ applied: true, stale: false, revision: body.revision, active: body.active_until !== null });
    },
  };
  async function start() {
    app = createSubscriptionsServer(options);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    origin = "http://127.0.0.1:" + app.server.address().port;
  }
  async function api(path, { body, headers = {}, auth = true, expected = 200 } = {}) {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(4000),
      headers: { ...headers, ...(auth && { authorization: "Bearer " + adminBearer }),
        ...(body !== undefined && { "content-type": "application/json" }) },
      body: typeof body === "string" ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const result = response.headers.get("content-type").includes("json") ? await response.json() : await response.text();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  async function webhook(event, expected = 200) {
    return api("/webhooks/stripe", { body: event.raw, headers: event.headers, auth: false, expected });
  }
  t.after(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });
  await start();
  const attempt = { subject: 22, plan: plans[0].key, request_id: id };
  const status = "/v1/admin/subscriptions/" + id;
  return {
    options, stripe, api, webhook, delivered, attempt, status,
    start: (fields = {}) => api("/v1/admin/checkout", { body: attempt, ...fields }),
    failMemberships: (fail) => { unavailable = fail; }, after: (seconds) => { clock = seconds * 1000; },
    restart: async () => { await app.close(); await start(); },
  };
}

test("test checkout is restricted to a trusted member, exact configured price and one open attempt", async (t) => {
  const f = await fixture(t);
  assert.throws(() => createSubscriptionsServer({ ...f.options, stripeKey: "sk_live_fixture_key_only" }), /test credentials/);
  assert.throws(() => createSubscriptionsServer({ ...f.options, membershipsBearer: f.options.adminBearer }), /distinct/);
  await f.start({ auth: false, expected: 401 });
  await f.start({ headers: { origin: f.stripe.origin }, expected: 401 });
  await f.start({ body: { ...f.attempt, amount: 1 }, expected: 400 });
  await f.start({ body: { ...f.attempt, subject: "22" }, expected: 400 });
  f.stripe.prices.get(plans[0].stripe_price).livemode = true;
  await f.start({ expected: 502 });
  f.stripe.prices.get(plans[0].stripe_price).livemode = false;
  assert.equal((await f.start()).checkout_url, f.stripe.checkout.url);
  await f.start({ body: { ...f.attempt, request_id: randomUUID() }, expected: 409 });
  await f.start({ body: { ...f.attempt, subject: 23 }, expected: 409 });
  assert.equal((await f.start()).state, "pending");
  assert.equal(f.stripe.requests.filter(([method]) => method === "POST").length, 1);
  assert.match(await f.api("/checkout/return", { auth: false }), /verified Stripe test-mode payment/);
  assert.equal(f.delivered.length, 0);
});

test("paid, failed, recovered, plan-changed and canceled events preserve verified period boundaries", async (t) => {
  const f = await fixture(t);
  await f.start();
  f.stripe.complete();
  const first = f.stripe.invoice({ paid: true, first: true });
  const firstEnd = f.stripe.item.current_period_end;
  const completion = f.stripe.signed("checkout.session.completed", f.stripe.checkout);
  await f.webhook({ ...completion, headers: {} }, 401);
  first.lines.data[0].pricing.price_details.price = plans[1].stripe_price;
  await f.webhook(completion);
  assert.equal((await f.api(f.status)).entitled, false);
  first.lines.data[0].pricing.price_details.price = plans[0].stripe_price;
  first.payments.data[0].payment.type = "other";
  await f.webhook(f.stripe.signed("invoice.paid", first));
  assert.equal((await f.api(f.status)).entitled, false);
  first.payments.data[0].payment.type = "payment_intent";
  f.failMemberships(true);
  await f.webhook(f.stripe.signed("invoice.paid", first));
  assert.equal((await f.api(f.status)).membership_delivery, "pending");
  const pendingRoute = "/v1/admin/pending-entitlements";
  await f.api(pendingRoute, { auth: false, expected: 401 });
  const pending = await f.api(pendingRoute);
  assert.deepEqual(pending, { items: [{ id: f.attempt.request_id, plan: plans[0].key, provider_state: "active",
    paid_tier: "silver", active_until: new Date(firstEnd * 1000).toISOString(), revision: 1 }], next_offset: null });
  const scoped = new URLSearchParams({ plan: plans[0].key, state: "active", action: "grant", order: "expiring",
    before: new Date(firstEnd * 1000 + 1).toISOString() });
  assert.deepEqual(await f.api(pendingRoute + "?" + scoped), pending);
  for (const selector of ["action=revoke", "plan=" + plans[1].key, "state=past_due",
    "before=" + encodeURIComponent(new Date(firstEnd * 1000).toISOString())]) {
    assert.equal((await f.api(pendingRoute + "?" + selector)).items.length, 0);
  }
  await f.api(pendingRoute + "?order=unknown", { expected: 400 });
  assert.equal(f.delivered.length, 0);
  await f.restart();
  f.failMemberships(false);
  const initial = await f.api(f.status + "/reconcile", { body: {} });
  assert.equal(initial.entitled_tier, "silver");
  assert.equal(initial.membership_delivery, "delivered");
  assert.deepEqual(await f.api(pendingRoute), { items: [], next_offset: null });
  assert.deepEqual(f.delivered[0], { subject: 22, tier: "silver", revision: 1, active_until: new Date(firstEnd * 1000).toISOString() });
  assert.equal((await f.webhook(completion)).replay, true);
  assert.equal(f.delivered.length, 1);

  const change = { request_id: randomUUID(), plan: plans[1].key };
  const switched = await f.api(f.status + "/change-plan", { body: change });
  assert.equal(switched.plan, "gold-monthly");
  assert.equal(switched.entitled_tier, "silver");
  await f.api(f.status + "/change-plan", { body: change });
  assert.equal(f.stripe.requests.filter(([method, address]) => method === "POST" && address.startsWith("/v1/subscriptions")).length, 1);

  f.after(firstEnd + 1);
  f.stripe.subscription.status = "past_due";
  const failed = f.stripe.invoice({ paid: false, advance: true, plan: plans[1] });
  await f.webhook(f.stripe.signed("invoice.payment_failed", failed));
  const failedState = await f.api(f.status);
  assert.equal(failedState.state, "past_due");
  assert.equal(failedState.entitled, false);
  assert.equal(f.delivered.length, 1);

  f.stripe.subscription.status = "active";
  const renewed = f.stripe.invoice({ paid: true, plan: plans[1] });
  renewed.payments.data.unshift({ ...renewed.payments.data[0], status: "canceled", amount_paid: null });
  const paid = f.stripe.signed("invoice.paid", renewed);
  await f.webhook(paid);
  await f.webhook(paid);
  assert.equal((await f.api(f.status)).entitled_tier, "gold");
  assert.equal(f.delivered[1].revision, 2);

  const cancellation = { request_id: randomUUID() };
  const scheduled = await f.api(f.status + "/cancel", { body: cancellation });
  assert.equal(scheduled.cancel_at_period_end, true);
  assert.equal(scheduled.entitled, true);
  f.stripe.subscription.status = "canceled";
  await f.webhook(f.stripe.signed("customer.subscription.deleted", f.stripe.subscription));
  assert.deepEqual(f.delivered[2], { subject: 22, tier: "gold", revision: 3, active_until: null });
  await f.webhook(f.stripe.signed("invoice.paid", renewed));
  const canceled = await f.api(f.status);
  assert.equal(canceled.state, "canceled");
  assert.equal(canceled.entitled, false);
  assert.equal(f.delivered.length, 3);
});

test("an unknown or changed provider subject cannot deliver an entitlement", async (t) => {
  const f = await fixture(t);
  await f.start();
  f.stripe.complete();
  f.stripe.invoice({ paid: true, first: true });
  f.stripe.subscription.metadata.kujo_subscription = randomUUID();
  await f.webhook(f.stripe.signed("checkout.session.completed", f.stripe.checkout), 409);
  assert.equal(f.delivered.length, 0);
});

test("expiry priority puts dated grants first and matches revocation even with a retained paid tier", async t => {
  const dir = await mkdtemp(join(tmpdir(), "subscriptions-expiry-priority-"));
  const store = subscriptionStore(join(dir, "state.sqlite"));
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const now = Date.UTC(2026, 11, 9), end = now / 1000;
  const earlier = randomUUID(), later = randomUUID(), revoked = randomUUID();
  const plan = plans[0];
  for (const [id, createdOffset, expiresOffset] of [[later, 0, 100], [revoked, 1, 80], [earlier, 2, 50]]) {
    store.attempt({ request_id: id, subject: createdOffset + 1, plan: plan.key }, now + createdOffset);
    store.observe(id, { id: "sub_" + id, state: "active", canceling: false, plan, end: end + expiresOffset }, true);
  }
  store.observe(revoked, { id: "sub_" + revoked, state: "canceled", canceling: false, plan, end }, false);
  const selected = { offset: 0, plan: null, state: null, before: null };
  const list = (byExpiry, revocation) => store.pendingDelivery({ ...selected, byExpiry, revocation }).map(row => row.id);
  assert.deepEqual(list(false, null), [later, revoked, earlier]);
  assert.deepEqual(list(true, null), [earlier, later, revoked]);
  assert.deepEqual(list(true, 1), [revoked]);
  assert.deepEqual(list(true, 0), [earlier, later]);
  assert.equal(store.get(revoked).paid_tier, plan.tier);
});

test("retrieving a Stripe subscription checkout rejects a different session", async () => {
  const reference = randomUUID();
  const provider = stripeBilling({ stripeKey, webhookSecret, siteUrl: "https://fixture.example", book: { prices: new Map() },
    fetchImpl: async () => Response.json({ id: "cs_test_different", object: "checkout.session", livemode: false,
      mode: "subscription", client_reference_id: reference, metadata: { kujo_subscription: reference }, status: "expired" }) });
  await assert.rejects(provider.checkout("cs_test_expected", reference), { status: 502 });
});


test("the subscription work bound includes queued requests for one reference", async () => {
  const id = randomUUID();
  const release = Promise.withResolvers();
  const row = { id, provider_id: "sub_fixture_busy", provider_state: "active", initial_plan: plans[0].key,
    revision: 0, delivered: 0, active_until: null };
  const provider = {
    async getSubscription() { await release.promise; return { id: row.provider_id, reference: id }; },
    async paidPeriod() { return false; },
  };
  const service = billingService({ book: {}, provider, store: { get: () => row, observe: () => row },
    membership: async () => assert.fail("No entitlement delivery is needed."), now: () => 0 });
  const promises = Array.from({ length: 128 }, () => service.reconcile(id));
  try {
    await assert.rejects(service.reconcile(id), { status: 503 });
  } finally { release.resolve(); await Promise.all(promises); }
  assert.equal((await service.reconcile(id)).subscription_id, id);
});
