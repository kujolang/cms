import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSubscriptionsServer } from "../src/server.mjs";
import { stripeFixture, stripeKey, webhookSecret, plans } from "../fixtures/stripe.mjs";

const path = process.env.MEMBERSHIPS_SOURCE;
if (!path) throw new Error("Set MEMBERSHIPS_SOURCE to a reviewed Memberships src/server.mjs with scoped subscription sync.");
const { createMembershipServer } = await import(pathToFileURL(resolve(path)).href);
const dir = await mkdtemp(join(tmpdir(), "kujo-p23-p24-composition-"));
const secret = () => randomBytes(32).toString("hex");
const session = () => "cms_session_" + secret();
const manager = session();
const member = session();
const stranger = session();
const bridge = secret();
const operator = secret();
const reference = randomUUID();
const stripe = stripeFixture(reference);
let now = Date.now();
const servers = [];

async function bind(server, close = () => new Promise((done) => server.close(done))) {
  servers.unshift(close);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return "http://127.0.0.1:" + server.address().port;
}
async function request(origin, path, { body, bearer, headers = {}, expected = 200 } = {}) {
  const response = await fetch(origin + path, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(5000),
    headers: { ...headers, ...(bearer && { authorization: "Bearer " + bearer }), ...(body && { "content-type": "application/json" }) },
    body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

try {
  const cms = await bind(createServer((req, res) => {
    let data;
    if (req.url === "/v1/extensions/catalog") data = { plugins: [{ status: "active", manifest: { key: "memberships" } }] };
    else if (req.url === "/v1/auth/me") {
      const token = req.headers["x-cms-session"];
      const id = [manager, member, stranger].indexOf(token) + 1;
      if (id) data = { authenticated: true, user: { id, status: "active", permissions: id === 1 ? ["memberships.manage"] : [] } };
    }
    res.writeHead(data ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: Boolean(data), data }));
  }));
  const memberships = await bind(createMembershipServer({
    cmsOrigin: cms, statusBearer: secret(), subscriptionsBearer: bridge, subscriptionTiers: ["silver", "gold"],
    databasePath: join(dir, "memberships.sqlite"), now: () => now,
  }));
  const subscriptionServer = createSubscriptionsServer({
    siteUrl: stripe.origin, plans, stripeKey, webhookSecret, adminBearer: operator, membershipsOrigin: memberships,
    membershipsBearer: bridge, databasePath: join(dir, "subscriptions.sqlite"), stripeFetch: stripe.fetchImpl, now: () => now,
  });
  const subscriptions = await bind(subscriptionServer.server, () => subscriptionServer.close());
  for (const [index, key] of ["silver", "gold"].entries()) {
    await request(memberships, "/v1/admin/tiers", {
      bearer: manager, body: { key, name: key, rank: index + 2, active: true, expected_version: 0 },
    });
    await request(memberships, "/v1/admin/resources", { bearer: manager, body: {
      key: key + "-reading", title: "Private member reading", summary: "Member resource", body: "Private " + key + " article",
      rule: { mode: "tiers", keys: [key] }, active: true, expected_version: 0,
    } });
  }
  const check = (key, token = member, expected = 200) =>
    request(memberships, "/v1/resources/" + key + "-reading", { bearer: token, expected });
  const status = "/v1/admin/subscriptions/" + reference;
  async function webhook(type, object) {
    const event = stripe.signed(type, object);
    await request(subscriptions, "/webhooks/stripe", { body: event.raw, headers: event.headers });
    return request(subscriptions, status, { bearer: operator });
  }
  await request(subscriptions, "/v1/admin/checkout", { bearer: operator, body: { subject: 2, plan: plans[0].key, request_id: reference } });
  await check("silver", member, 404);
  stripe.complete();
  stripe.invoice({ paid: true, first: true });
  assert.equal((await webhook("checkout.session.completed", stripe.checkout)).membership_delivery, "delivered");
  assert.equal((await check("silver")).body, "Private silver article");
  await check("silver", stranger, 404);
  await check("gold", member, 404);

  now = (stripe.item.current_period_end + 1) * 1000;
  stripe.subscription.status = "past_due";
  await webhook("invoice.payment_failed", stripe.invoice({ paid: false, advance: true }));
  await check("silver", member, 404);
  stripe.subscription.status = "active";
  assert.equal((await webhook("invoice.paid", stripe.invoice({ paid: true }))).membership_delivery, "delivered");
  await check("silver");
  await request(subscriptions, status + "/change-plan", { bearer: operator, body: { request_id: randomUUID(), plan: plans[1].key } });
  await check("silver");
  await check("gold", member, 404);

  now = (stripe.item.current_period_end + 1) * 1000;
  assert.equal((await webhook("invoice.paid", stripe.invoice({ paid: true, advance: true, plan: plans[1] }))).membership_delivery, "delivered");
  await check("silver", member, 404);
  await check("gold");
  await request(subscriptions, status + "/cancel", { bearer: operator, body: { request_id: randomUUID() } });
  await check("gold");
  stripe.subscription.status = "canceled";
  assert.equal((await webhook("customer.subscription.deleted", stripe.subscription)).membership_delivery, "delivered");
  await check("gold", member, 404);
  console.log("Real Subscription and Membership connectors verified payment-gated content, failed renewal expiry, renewed access, a plan change, and cancellation revocation.");
} finally {
  await Promise.all(servers.map((close) => close()));
  await rm(dir, { recursive: true, force: true });
}
