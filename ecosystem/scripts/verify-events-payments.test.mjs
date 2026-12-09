import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createPaymentsServer } from "../packages/payments/src/server.mjs";

const secret = () => randomBytes(32).toString("hex");
const now = Date.now;
const amount = 2500;

test("Events holds one space and registers only after Payments verifies sandbox settlement", { timeout: 45_000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const checkoutBearer = secret();
  const settlementBearer = secret();
  const paymentAdmin = secret();
  const webhookSecret = "whsec_event_fixture_only";
  let clock = now();
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const events = "http://127.0.0.1:" + port;
  const sessions = new Map();
  const providerCalls = { checkout: 0, refund: 0 };
  const paymentsApp = createPaymentsServer({
    siteUrl: "https://events.example.test", stripeKey: "sk_test_event_fixture_only", webhookSecret,
    commerceOrigin: events, commerceBearer: settlementBearer, integrationBearer: checkoutBearer,
    adminBearer: paymentAdmin, databasePath: join(scratch, "payments.sqlite"), now: () => clock,
    stripeFetch: async (url, options) => {
      const path = new URL(url);
      assert.equal(path.origin, "https://api.stripe.com");
      if (path.pathname === "/v1/checkout/sessions" && options.method === "POST") {
        providerCalls.checkout += 1;
        assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), String(amount));
        const reference = options.body.get("metadata[order_id]");
        const id = "cs_test_events_" + reference.replaceAll("-", "");
        const detail = { object: "checkout.session", livemode: false, id, mode: "payment", status: "open",
          payment_status: "unpaid", payment_intent: null, amount_total: amount, currency: "usd",
          client_reference_id: options.body.get("client_reference_id"), url: "https://checkout.stripe.com/c/pay/" + id,
          metadata: { checkout_attempt: options.body.get("client_reference_id"), order_id: reference },
        };
        sessions.set(reference, detail);
        return Response.json(detail);
      }
      if (path.pathname === "/v1/refunds" && options.method === "POST") {
        providerCalls.refund += 1;
        const reference = options.body.get("metadata[payment_refund]");
        const intent = options.body.get("payment_intent");
        assert.ok([...sessions.values()].some(session => session.payment_intent === intent));
        return Response.json({ object: "refund", livemode: false, id: "re_events_" + reference.replaceAll("-", ""),
          payment_intent: intent, amount: Number(options.body.get("amount")), currency: "usd",
          status: "succeeded", metadata: { payment_refund: reference },
        });
      }
      const session = [...sessions.values()].find(item => path.pathname.endsWith("/" + item.id));
      if (options.method === "GET" && session) return Response.json(session);
      throw new Error("Only the local Stripe protocol fixture is allowed");
    },
  });
  const payments = await listen(t, paymentsApp.server);
  t.after(() => paymentsApp.close());
  const eventsServer = createEventsServer({
    cmsOrigin: base, statusBearer: secret(), databasePath: join(scratch, "events.sqlite"), now: () => clock,
    paymentsOrigin: payments, paymentsCheckoutBearer: checkoutBearer, paymentsSettlementBearer: settlementBearer,
  });
  eventsServer.listen(port, "127.0.0.1");
  await once(eventsServer, "listening");
  t.after(() => new Promise(resolve => eventsServer.close(resolve)));
  const evidence = JSON.parse(await readFile(new URL("../evidence/events.json", import.meta.url), "utf8"));
  let eventsPlugin;
  for (const [key, service] of [["events", events], ["payments", payments]]) {
    const installed = await install(env, key, key, "plugin");
    const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === key);
    if (key === "events") {
      assert.equal(installed.package.sha256, evidence.sha256);
      eventsPlugin = installed.extension.id;
    }
    await patch(base, env, "/v1/plugins/" + installed.extension.id, {
      status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
    });
  }
  await request("/v1/content-types", { payload: { type_key: "event", label: "Events", singular_label: "Event" } });
  const start = clock + 2 * 86_400_000;
  const eventMeta = capacity => ({ event: { starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 3600_000).toISOString(), capacity, venue: { name: "Fixture Hall" },
    ticket_price: { amount_minor: amount, currency: "USD" },
  } });
  const createEvent = (slug, capacity = 1) => request("/v1/entries", { payload: {
    content_type_key: "event", slug, title: "Fictitious ticket workshop", status: "published",
    body: "An offline paid ticket fixture.", meta: eventMeta(capacity),
  } });
  const event = await createEvent("ticket-workshop");
  async function account(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username, email: username + "@example.test",
      status: "active", password_hash: secret(), password_salt: secret(),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const manager = await account("ticket-operator", "super_admin");
  const attendee = await account("ticket-first", "subscriber");
  const outsider = await account("ticket-second", "subscriber");
  async function call(service, path, { token, body, headers = {}, expected = 200 } = {}) {
    const response = await fetch(service + path, { method: body ? "POST" : "GET",
      headers: { ...(token && { authorization: "Bearer " + token }), ...(body && { "content-type": "application/json" }), ...headers },
      ...(body && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  function paidEvent(order, eventId) {
    const session = sessions.get(order);
    Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: "pi_events_" + order.replaceAll("-", ""), url: null });
    const raw = JSON.stringify({ id: eventId, livemode: false, type: "checkout.session.completed", data: { object: { ...session } } });
    const timestamp = Math.floor(now() / 1000);
    const hash = createHmac("sha256", webhookSecret).update(timestamp + "." + raw).digest("hex");
    return { body: raw, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + hash } };
  }
  const listing = "/v1/events/" + event.slug;
  const first = randomUUID();
  const second = randomUUID();
  const availability = async () => (await call(events, listing)).places_remaining;
  const receipt = (id, token) => call(events, "/v1/me/tickets/" + id, { token });
  const enrollments = token => call(events, "/v1/me/registrations", { token });
  assert.equal(await availability(), 1);
  const publicEvent = await fetch(events + "/events/" + event.slug);
  assert.equal(publicEvent.status, 200);
  assert.match(await publicEvent.text(), /Ticket price \$25\.00/u);
  await call(events, listing + "/registrations", { body: {}, token: attendee, expected: 409 });
  await call(events, listing + "/checkout", { body: { request_id: first, amount_minor: 1 }, token: attendee, expected: 400 });
  const hold = await call(events, listing + "/checkout", { body: { request_id: first }, token: attendee });
  assert.match(hold.checkout_url, /^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/u);
  assert.equal(await availability(), 0);
  assert.deepEqual(await enrollments(attendee), { registrations: [] });
  assert.equal((await receipt(first, attendee)).status, "held");
  await call(events, "/v1/me/tickets/" + first, { token: outsider, expected: 404 });
  await call(events, listing + "/checkout", { body: { request_id: second }, token: outsider, expected: 409 });
  await call(events, listing + "/checkout", { body: { request_id: first }, token: outsider, expected: 404 });
  assert.equal((await call(events, listing + "/checkout", { body: { request_id: first }, token: attendee })).checkout_url, hold.checkout_url);
  assert.equal(providerCalls.checkout, 1);
  await call(events, "/v1/integrations/payments", { token: checkoutBearer, body: { order_id: first, amount_minor: amount,
    currency: "USD", status: "paid", event_id: "evt_spoofed" }, expected: 401 });
  const paid = paidEvent(first, "evt_event_fixture_first");
  await call(payments, "/webhooks/stripe", { body: paid.body, expected: 401 });
  assert.equal((await receipt(first, attendee)).status, "held");
  await call(payments, "/webhooks/stripe", paid);
  assert.equal((await call(payments, "/webhooks/stripe", paid)).replay, true);
  const confirmation = await receipt(first, attendee);
  assert.equal(confirmation.status, "paid");
  const registrations = await enrollments(attendee);
  assert.equal(registrations.registrations.length, 1);
  assert.equal(registrations.registrations[0].id, confirmation.registration_id);
  assert.equal(await availability(), 0);
  await call(events, "/v1/registrations/" + confirmation.registration_id + "/cancel", { token: attendee, body: {}, expected: 409 });
  await call(events, "/v1/registrations/" + confirmation.registration_id + "/attendance", { token: manager, body: { present: true } });

  const refund = { order_id: first, request_id: randomUUID(), amount_minor: amount };
  await call(payments, "/v1/admin/refunds", { token: checkoutBearer, body: refund, expected: 401 });
  const refunded = await call(payments, "/v1/admin/refunds", { token: paymentAdmin, body: refund });
  assert.equal(refunded.commerce_delivery, "delivered");
  assert.equal((await call(payments, "/v1/admin/refunds", { token: paymentAdmin, body: refund })).status, "succeeded");
  assert.equal(providerCalls.refund, 1);
  assert.equal((await receipt(first, attendee)).status, "refunded");
  assert.equal((await enrollments(attendee)).registrations[0].state, "cancelled");
  assert.equal(await availability(), 1);

  await call(events, listing + "/checkout", { body: { request_id: second }, token: outsider });
  clock += 31 * 60_000;
  assert.equal(await availability(), 1);
  await call(payments, "/webhooks/stripe", paidEvent(second, "evt_event_fixture_late"));
  assert.equal((await receipt(second, outsider)).status, "payment_review");
  assert.deepEqual(await enrollments(outsider), { registrations: [] });
  assert.equal(await availability(), 1);

  async function holdTicket(entry, token) {
    const id = randomUUID();
    const opened = await call(events, "/v1/events/" + entry.slug + "/checkout", { body: { request_id: id }, token });
    assert.equal(opened.status, "held");
    return id;
  }
  async function assertReview(id, token) {
    const result = await receipt(id, token);
    assert.equal(result.status, "payment_review");
    assert.equal(result.registration_id, null);
  }
  const withdrawn = await createEvent("withdrawn-ticket-event");
  const withdrawnHold = await holdTicket(withdrawn, outsider);
  await patch(base, env, "/v1/entries/" + withdrawn.id, { status: "draft" });
  const withdrawal = paidEvent(withdrawnHold, "evt_event_fixture_withdrawn");
  await call(payments, "/webhooks/stripe", withdrawal);
  await assertReview(withdrawnHold, outsider);
  assert.deepEqual(await enrollments(outsider), { registrations: [] });
  await patch(base, env, "/v1/entries/" + withdrawn.id, { status: "published" });
  assert.equal((await call(payments, "/webhooks/stripe", withdrawal)).replay, true);
  await assertReview(withdrawnHold, outsider);

  const deactivated = await createEvent("deactivated-ticket-event");
  const inactiveHold = await holdTicket(deactivated, outsider);
  await patch(base, env, "/v1/plugins/" + eventsPlugin, { status: "inactive" });
  await call(payments, "/webhooks/stripe", paidEvent(inactiveHold, "evt_event_fixture_inactive"));
  await assertReview(inactiveHold, outsider);
  assert.deepEqual(await enrollments(outsider), { registrations: [] });
  await patch(base, env, "/v1/plugins/" + eventsPlugin, { status: "active" });

  const reduced = await createEvent("reduced-ticket-event", 2);
  const reducedFirst = await holdTicket(reduced, attendee);
  const reducedSecond = await holdTicket(reduced, outsider);
  await patch(base, env, "/v1/entries/" + reduced.id, { meta: eventMeta(1) });
  await Promise.all([
    call(payments, "/webhooks/stripe", paidEvent(reducedFirst, "evt_event_fixture_capacity_first")),
    call(payments, "/webhooks/stripe", paidEvent(reducedSecond, "evt_event_fixture_capacity_second")),
  ]);
  const reducedOrders = await Promise.all([receipt(reducedFirst, attendee), receipt(reducedSecond, outsider)]);
  assert.deepEqual(reducedOrders.map(item => item.status).sort(), ["paid", "payment_review"]);
  assert.equal(reducedOrders.find(item => item.status === "payment_review").registration_id, null);
  const roster = await call(events, "/v1/admin/events/" + reduced.id + "/registrations", { token: manager });
  assert.equal(roster.registrations.length, 1);
});
