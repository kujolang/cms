import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDonationsServer } from "../src/server.mjs";
import { campaigns } from "../src/model.mjs";

const source = JSON.parse(await readFile(new URL("../fixtures/campaigns.json", import.meta.url), "utf8"));
const campaign = "/v1/campaigns/community-garden";
const bearer = () => randomBytes(32).toString("hex");
const attempt = () => ({ request_id: randomUUID(), receipt_secret: bearer(), amount_minor: 1234,
  donor_name: "Private Fixture Name", website: "" });
function settlement(donor) {
  return { order_id: donor.request_id, event_id: randomUUID(), amount_minor: donor.amount_minor, currency: "USD", status: "paid" };
}

async function fixture(t, campaignSource = source) {
  const directory = await mkdtemp(join(tmpdir(), "kujo-donations-test-"));
  const checkoutBearer = bearer();
  const settlementBearer = bearer();
  const adminBearer = bearer();
  const siteUrl = "https://donations.example.test";
  const paymentsOrigin = "http://127.0.0.1:4336";
  let clock = Date.now();
  let app, origin;
  let mode = "test";
  let candidate = "https://checkout.stripe.com/c/pay/cs_test_fixture123";
  const requests = [];
  async function start() {
    app = createDonationsServer({
      siteUrl, campaignSource, databasePath: join(directory, "test.sqlite"), paymentsOrigin,
      checkoutBearer, settlementBearer, adminBearer, now: () => clock,
      fetchImpl: async (url, request) => {
        requests.push(url);
        if (url === paymentsOrigin + "/health") return Response.json({ ready: true, mode, provider: "stripe" });
        assert.equal(url, paymentsOrigin + "/v1/integrations/checkout");
        assert.equal(request.headers.authorization, "Bearer " + checkoutBearer);
        const order = JSON.parse(request.body);
        assert.deepEqual(Object.keys(order), ["order_id"]);
        const status = await call("/v1/integrations/orders/" + order.order_id, { bearer: settlementBearer });
        assert.equal(status.code, 200);
        return Response.json({
          order_id: order.order_id, checkout_url: candidate, provider_session_id: "cs_test_fixture123",
          amount_minor: status.data.total_minor, currency: status.data.currency,
        });
      },
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    origin = "http://127.0.0.1:" + app.server.address().port;
  }
  async function call(path, { body, bearer, headers = {} } = {}) {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, ...(bearer && { authorization: "Bearer " + bearer }),
        ...(body && { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const isJson = response.headers.get("content-type").startsWith("application/json");
    return { code: response.status, headers: response.headers, data: isJson ? await response.json() : await response.text() };
  }
  t.after(async () => {
    await app?.close();
    await rm(directory, { force: true, recursive: true });
  });
  await start();
  return {
    call, settlementBearer, adminBearer, requests, siteUrl,
    advance: (ms) => { clock += ms; }, chooseMode: (value) => { mode = value; },
    chooseDestination: (value) => { candidate = value; },
    restart: async () => { await app.close(); await start(); },
  };
}

test("only exact approved campaign money and safe configuration are accepted", () => {
  assert.equal(campaigns(source).size, 1);
  for (const patch of [
    { currency: "JPY" }, { minimum_minor: 0 }, { presets_minor: Array(1) }, { presets_minor: [100, 100] }, { maximum_minor: 4000.25 },
    { purpose: "" }, { key: "../bad" }, { provider_api_key: "ignored" },
  ]) assert.throws(() => campaigns([{ ...source[0], ...patch }]));
  assert.throws(() => campaigns([source[0], source[0]]));
});

test("sandbox checkout binds approved amount, excludes donor identity from checkout and hides price and progress mutations", async (t) => {
  const f = await fixture(t);
  const donor = attempt();
  const page = await f.call("/campaigns/community-garden");
  assert.equal(page.code, 200);
  assert.match(page.data, /Community garden supplies/);
  assert.match(page.data, /Go to test checkout/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal((await f.call(campaign + "/contribute", { body: donor, headers: { origin: "https://other.example.test" } })).code, 403);
  for (const data of [{ amount_minor: 100.01 }, { amount_minor: 50001 }, { currency: "EUR" }, { receipt_secret: "short" }]) {
    assert.equal((await f.call(campaign + "/contribute", { body: { ...donor, ...data } })).code, 400);
  }
  assert.equal((await f.call(campaign + "/contribute", { body: { ...donor, website: "bot" } })).code, 202);
  assert.equal(f.requests.length, 0);
  const opened = await f.call(campaign + "/contribute", { body: donor, headers: { origin: f.siteUrl } });
  assert.equal(opened.code, 200);
  assert.equal(opened.data.amount_minor, 1234);
  assert.equal(opened.data.status, "held");
  assert.equal(opened.data.checkout_url, "https://checkout.stripe.com/c/pay/cs_test_fixture123");
  const receipt = "/v1/contributions/" + donor.request_id;
  assert.equal((await f.call(receipt)).code, 404);
  assert.equal((await f.call(receipt, { bearer: bearer() })).code, 404);
  assert.equal((await f.call(receipt, { bearer: donor.receipt_secret })).data.donor_name, donor.donor_name);
  const returning = await f.call("/checkout/return");
  assert.match(returning.data, /Contribution history in this tab/);
  assert.ok(!returning.data.includes(donor.donor_name));
  assert.ok(!JSON.stringify((await f.call(campaign)).data).includes(donor.donor_name));
  assert.equal((await f.call(campaign)).data.confirmed_minor, 0);
  assert.equal((await f.call(campaign + "/contribute", { body: { ...donor, amount_minor: 500 } })).code, 409);
  assert.equal((await f.call("/v1/admin/summary", { bearer: f.settlementBearer })).code, 401);
  assert.equal((await f.call("/v1/admin/contributions", { bearer: f.adminBearer })).data.items[0].donor_name, donor.donor_name);
});

test("live provider claims and unexpected hosted destinations never reach the browser", async (t) => {
  const f = await fixture(t);
  const donor = attempt();
  f.chooseMode("live");
  assert.equal((await f.call(campaign + "/contribute", { body: donor })).code, 503);
  assert.equal(f.requests.length, 1);
  f.chooseMode("test");
  for (const url of ["bad URI", "https://somewhere.example/cs_test_fixture123",
    "https://checkout.stripe.com/c/pay/cs_live_fixture123", "https://user@checkout.stripe.com/c/pay/cs_test_fixture123"]) {
    f.chooseDestination(url);
    assert.equal((await f.call(campaign + "/contribute", { body: donor })).code, 503);
  }
});

test("authenticated matching settlement is durable, idempotent and flags late payments without counting them", async (t) => {
  const f = await fixture(t);
  const donor = attempt();
  const late = attempt();
  const path = "/v1/integrations/payments";
  for (const body of [donor, late]) assert.equal((await f.call(campaign + "/contribute", { body })).code, 200);
  const body = settlement(donor);
  assert.equal((await f.call(path, { body })).code, 401);
  assert.equal((await f.call(path, { body, bearer: f.adminBearer })).code, 401);
  assert.equal((await f.call(path, { body, bearer: f.settlementBearer, headers: { origin: f.siteUrl } })).code, 401);
  for (const changed of [{ amount_minor: 500 }, { currency: "EUR" }, { status: "pending" }]) {
    assert.equal((await f.call(path, { body: { ...body, ...changed }, bearer: f.settlementBearer })).code, 409);
  }
  for (const event_id of [body.event_id, body.event_id, randomUUID()]) {
    assert.equal((await f.call(path, { body: { ...body, event_id }, bearer: f.settlementBearer })).data.status, "paid");
  }
  assert.equal((await f.call(path, { body: { ...settlement(late), event_id: body.event_id }, bearer: f.settlementBearer })).code, 409);
  f.advance(31 * 60 * 1000);
  const latePath = "/v1/contributions/" + late.request_id;
  assert.equal((await f.call(latePath, { bearer: late.receipt_secret })).data.status, "expired");
  assert.equal((await f.call(path, { body: settlement(late), bearer: f.settlementBearer })).data.status, "payment_review");
  await f.restart();
  const result = await f.call(campaign);
  assert.equal(result.data.confirmed_count, 1);
  assert.equal(result.data.confirmed_minor, 1234);
  assert.equal((await f.call(latePath, { bearer: late.receipt_secret })).data.status, "payment_review");
  assert.deepEqual((await f.call("/v1/admin/summary", { bearer: f.adminBearer })).data, { campaigns: 1, confirmed: 1, needs_review: 1 });
});

test("campaign filters separate private contribution history", async t => {
  const f = await fixture(t, [...source, { ...source[0], key: "reading-room" }]);
  for (const path of [campaign, "/v1/campaigns/reading-room"]) {
    assert.equal((await f.call(path + "/contribute", { body: attempt() })).code, 200);
  }
  const history = "/v1/admin/contributions";
  const admin = { bearer: f.adminBearer };
  assert.equal((await f.call(history, admin)).data.items.length, 2);
  const filtered = await f.call(history + "?campaign=reading-room", admin);
  assert.deepEqual(filtered.data.items.map(row => row.campaign), ["reading-room"]);
  assert.equal(filtered.data.next_offset, null);
  assert.equal((await f.call(history + "?campaign=reading-room", { bearer: f.settlementBearer })).code, 401);
  assert.equal((await f.call(history + "?campaign=INVALID", admin)).code, 400);
});

test("private reconciliation filters ledger times, currency, intervals and current status", async t => {
  const f = await fixture(t);
  const donor = attempt();
  assert.equal((await f.call(campaign + "/contribute", { body: donor })).code, 200);
  const history = "/v1/admin/contributions";
  const admin = { bearer: f.adminBearer };
  const ledger = await f.call(history + "?view=ledger&currency=USD&interval=once&state=held", admin);
  for (const query of ["state=paid&state=held", "offset=0x19", "curreny=USD"]) {
    assert.equal((await f.call(history + "?" + query, admin)).code, 400);
  }
  assert.equal(ledger.data.items.length, 1);
  const [row] = ledger.data.items;
  assert.equal(row.contribution_id, donor.request_id);
  assert.ok(!JSON.stringify(row).includes(donor.donor_name));
  for (const mismatch of ["currency=CAD", "interval=month", "state=paid", "until=" + row.created_at]) {
    assert.deepEqual((await f.call(history + "?" + mismatch, admin)).data.items, []);
  }
  assert.equal((await f.call(history + "?from=" + row.created_at, admin)).data.items.length, 1);
  assert.equal((await f.call("/v1/integrations/payments", { bearer: f.settlementBearer, body: settlement(donor) })).code, 200);
  assert.equal((await f.call(history + "?state=paid&view=ledger", admin)).data.items[0].state, "paid");
  assert.equal((await f.call(history + "?state=held", admin)).data.items.length, 0);
});
