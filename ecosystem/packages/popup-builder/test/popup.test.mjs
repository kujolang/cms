import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { delayFitsWindow, previewPromotions, safeLink, targets, validatePromotions } from "../src/config.mjs";
import { createPopupServer } from "../src/server.mjs";

const starting = {
  id: "intro-dialog", campaign: "spring-demo", title: "A promotion",
  description: "<img src=x onerror=alert(1)>",
  routes: [{ path: "/shop", match: "prefix" }],
  trigger: { type: "button" }, cap: { mode: "document" }, requires_consent: false,
  starts_at: "2028-02-29T00:00:00Z", ends_at: "2028-03-01T00:00:00Z", link: { label: "Details", href: "/details" },
};

test("offline operator preview shares route and schedule rules and reports consent for rolling caps", () => {
  const rolling = { ...starting, cap: { mode: "rolling", limit: 2, hours: 24 } };
  assert.deepEqual(previewPromotions([rolling], "/shop/item/", rolling.starts_at), [{
    id: rolling.id, campaign: rolling.campaign, trigger: rolling.trigger, cap: rolling.cap, requires_consent: true,
  }]);
  assert.deepEqual(previewPromotions([rolling], "/shopper", rolling.starts_at), []);
  assert.deepEqual(previewPromotions([rolling], "/shop", rolling.ends_at), []);
  assert.throws(() => previewPromotions([rolling], "/shop?visitor=example", rolling.starts_at), /pathname/);
});

test("Validates the exact operator contract and canonical date range", () => {
  const [promotion] = validatePromotions([starting]);
  assert.deepEqual(promotion, starting);
  assert.equal(targets(promotion, "/shop/item/", Date.parse(starting.starts_at)), true);
  assert.equal(targets(promotion, "/shop/item/", NaN), false);
  assert.equal(targets(promotion, "/shopper", Date.parse(starting.starts_at)), false);
  assert.equal(targets(promotion, "/shop", Date.parse(starting.ends_at)), false);
  assert.equal(targets(promotion, "/", Date.parse(starting.starts_at)), false);
  const invalid = [
    { starts_at: "2028-02-30T00:00:00Z" },
    { ends_at: starting.starts_at },
    { trigger: { type: "delay", milliseconds: 500 } },
    { trigger: { type: "button", milliseconds: 10000 } },
    { routes: [{ path: "/shop?secret=1", match: "prefix" }] },
    { cap: { mode: "rolling", limit: 11, hours: 1 } },
    { requires_consent: "true" },
    { link: { label: "Details", href: "https://user:secret@site.example" } },
    { unknown: "option" },
  ];
  for (const fields of invalid) assert.throws(() => validatePromotions([{ ...starting, ...fields }]), /Invalid promotion/u);
  assert.throws(() => validatePromotions([starting, starting]), /index 1/u);
  assert.equal(safeLink("//other.example"), null);
  assert.equal(safeLink("/\\other.example"), null);
  assert.equal(safeLink("javascript:alert(1)"), null);
  assert.equal(safeLink("https://example.com/go"), "https://example.com/go");
});

test("Service delivers explicit config only while the CMS catalog confirms activation", async (t) => {
  let active = false, failure = false;
  let source;
  let discarded = false;
  const server = await createPopupServer({
    cmsOrigin: "https://cms.example", config: [starting],
    fetcher: async (url, options) => {
      source = { url, options };
      if (failure) return new Response(new ReadableStream({ cancel() { discarded = true; } }), { status: 503 });
      return Response.json({ ok: true, data: { plugins: [{ status: active ? "active" : "inactive", manifest: { key: "popup-builder" } }] } });
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const site = "http://127.0.0.1:" + server.address().port;
  const endpoint = site + "/popup/v1/promotions";
  assert.deepEqual(await (await fetch(endpoint)).json(), []);
  active = true;
  const response = await fetch(endpoint, { headers: { Authorization: "Bearer not forwarded", Cookie: "ignored=yes" } });
  assert.deepEqual(await response.json(), [starting]);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(source.options.headers, { Accept: "application/json" });
  assert.equal(source.url, "https://cms.example/v1/extensions/catalog");
  assert.equal(source.options.credentials, "omit");
  assert.equal(source.options.redirect, "error");
  const module = await fetch(site + "/popup/client.mjs", { method: "HEAD" });
  assert.match(module.headers.get("content-type"), /text\/javascript/u);
  assert.equal(await module.text(), "");
  assert.equal((await fetch(endpoint, { method: "POST" })).status, 405);
  assert.equal((await fetch(site + "/popup/config.json")).status, 404);
  failure = true;
  const unavailable = await fetch(endpoint);
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /A promotion/u);
  assert.equal(discarded, true);
});

test("campaign exceptions, ordering, and preview timing use the browser eligibility rules", () => {
  const delayed = { ...starting, trigger: { type: "delay", milliseconds: 1500 },
    exclude: [{ path: "/shop/account", match: "prefix" }] };
  const [promotion] = validatePromotions([delayed]);
  assert.equal(targets(promotion, "/shop/account/edit", Date.parse(starting.starts_at)), false);
  assert.equal(targets(promotion, "/shop/accounts", Date.parse(starting.starts_at)), true);
  const high = { ...starting, id: "high-priority", priority: 10 };
  assert.deepEqual(previewPromotions([delayed, high], "/shop", starting.starts_at).map(row => row.id), [high.id, delayed.id]);
  const explain = (path, at) => previewPromotions([delayed], path, at, { explain: true })[0];
  assert.equal(explain("/shop/account", starting.starts_at).status, "excluded");
  assert.equal(explain("/shop", "2028-02-28T00:00:00Z").status, "not_started");
  assert.equal(explain("/shop", starting.ends_at).status, "expired");
  assert.equal(explain("/shop", "2028-02-29T23:59:59Z").delay_fits_window, false);
  assert.equal(delayFitsWindow(promotion, Date.parse(starting.starts_at)), true);
});

test("sparse promotions, inclusion routes, and exclusion routes fail configuration", () => {
  assert.throws(() => validatePromotions(Array(1)), /Invalid promotion at index 0/u);
  assert.throws(() => validatePromotions([{ ...starting, routes: Array(1) }]), /Invalid promotion at index 0/u);
  assert.throws(() => validatePromotions([{ ...starting, exclude: Array(1) }]), /Invalid promotion at index 0/u);
});


test("presentation presets are validated and remain visible in the operator preview", () => {
  const appearance = { palette: "ink", placement: "bottom", width: "wide" };
  assert.deepEqual(validatePromotions([{ ...starting, appearance }])[0].appearance, appearance);
  assert.deepEqual(previewPromotions([{ ...starting, appearance }], "/shop", starting.starts_at, { explain: true })[0].appearance, appearance);
  assert.throws(() => validatePromotions([{ ...starting, appearance: { palette: 'light" style="color:red' } }]), /Invalid promotion/u);
  assert.throws(() => validatePromotions([{ ...starting, appearance: { background: "#000000" } }]), /Invalid promotion/u);
});

test("promotion appearance requires a JSON record", () => {
  for (const appearance of [new Date(0), new Map()]) {
    assert.throws(() => validatePromotions([{ ...starting, appearance }]), /Invalid promotion/u);
  }
  const appearance = Object.assign(Object.create(null), { palette: "ink" });
  assert.deepEqual(validatePromotions([{ ...starting, appearance }])[0].appearance, { palette: "ink" });
});
