import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { theme } from "../packages/tradesman-theme/app/theme.mjs";
import { kit } from "../packages/tradesman-theme/kit.mjs";
import { createBookingServer } from "../packages/bookings/src/server.mjs";
import schedule from "../packages/bookings/examples/schedule.json" with { type: "json" };
import { createReviewsServer } from "../packages/reviews-testimonials/src/server.mjs";
import { createFormsServer } from "../packages/forms-builder/src/server.mjs";
import { createCrmServer } from "../packages/crm/src/server.mjs";
import { createLeadServer } from "../packages/lead-manager/src/server.mjs";

const site = "https://weatherproofing.example";
const secret = key => "home-services-fixture-credential-" + key;

test("B06 publishes the Tradesman site with routed quote forms, bookings and moderated testimonials", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, {
    CMS_SITE_URL: site, CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true", CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_BOOKINGS_BEARER: secret("bookings"), CMS_PLUGIN_REVIEWS_TESTIMONIALS_BEARER: secret("reviews"),
    CMS_PLUGIN_FORMS_BUILDER_BEARER: secret("forms"), CMS_PLUGIN_CRM_BEARER: secret("crm"),
    CMS_PLUGIN_LEAD_MANAGER_BEARER: secret("leads"),
  });
  const archive = process.env.B06_BLUEPRINT_ARCHIVE_DIR;
  const source = archive ?? join(repository, "ecosystem/blueprints/home-services-business");
  const runtime = name => archive ? pathToFileURL(join(archive, "runtime", name)).href : new URL("../blueprints/" + name, import.meta.url).href;
  const { createHomeServicesSite } = await import(runtime("home-services-site.mjs"));
  const { createFormsLeadBridge } = await import(runtime("forms-lead-bridge.mjs"));
  const input = await loadBlueprint(join(source, "blueprint.json"));
  const json = async name => JSON.parse(await readFile(join(source, name), "utf8"));
  const quoteForm = await json("quote-form.example.json");
  const projection = await json("quote-lead-projection.example.json");
  const accepted = await install(env, "tradesman", "tradesman-theme", "theme");
  await patch(base, env, "/v1/themes/" + accepted.extension.id, {
    status: "active", config: { package_manifest: accepted.manifest, package: accepted.package, storage: accepted.storage,
      settings: { ...accepted.manifest.defaults, ...input.value.theme.settings } },
  });
  const notifications = [];
  const notificationUrl = "https://bridge.weatherproofing.example/forms/submitted";
  let bridge;
  const forms = createFormsServer({
    origin: site, adminBearer: secret("forms"), databasePath: join(scratch, "forms.sqlite"),
    integrationBearer: secret("projection"), notificationUrl, notificationKey: secret("notification"),
    integrationProjection: projection,
    fetchImpl: async (url, options) => {
      assert.equal(url, notificationUrl);
      notifications.push(options);
      return fetch(bridge + "/forms/submitted", options);
    },
  });
  const reviews = createReviewsServer({ publicOrigin: site, adminBearer: secret("reviews"), databasePath: join(scratch, "reviews.sqlite") });
  const services = {
    forms_builder: await listen(t, forms.server),
    reviews_testimonials: await listen(t, reviews.server),
    bookings: await listen(t, createBookingServer({ cmsOrigin: base, publicOrigin: site, statusBearer: secret("bookings"),
      receiptSecret: secret("booking-requests"), databasePath: join(scratch, "bookings.sqlite"), config: schedule,
      now: () => Date.parse("2026-02-09T12:00:00Z") })),
    crm: await listen(t, createCrmServer({ cmsOrigin: base, databasePath: join(scratch, "crm.sqlite"),
      statusBearer: secret("crm"), ingestBearer: secret("crm-intake"), receiptSecret: secret("crm-receipts") })),
  };
  services.lead_manager = await listen(t, createLeadServer({
    cmsOrigin: base, crmOrigin: services.crm, publicOrigin: site, databasePath: join(scratch, "leads.sqlite"),
    statusBearer: secret("leads"), crmBearer: secret("crm-intake"), formsBearer: secret("lead-intake"), receiptSecret: secret("lead-receipts"),
  }));
  bridge = await listen(t, createFormsLeadBridge({
    forms: services.forms_builder, leads: services.lead_manager, signingKey: secret("notification"),
    formsBearer: secret("projection"), leadBearer: secret("lead-intake"), formKeys: [quoteForm.key],
  }));
  t.after(() => forms.close());
  if (reviews.close) t.after(() => reviews.close());

  const dependencies = input.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.map(item => install(env, item.key, item.key.replaceAll("_", "-"), "plugin")));
  const installed = (await request("/v1/plugins")).items;
  for (const item of dependencies) {
    const row = installed.find(record => record.plugin_key === item.key);
    await patch(base, env, "/v1/plugins/" + row.id, {
      status: "active", config: { ...JSON.parse(row.config_json), settings: { service_url: services[item.key] } },
    });
  }
  const imported = await applyBlueprint(input, request, env);
  assert.equal(imported.blocked, false, JSON.stringify(imported));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);

  const themeOrigin = await listen(t, kit.createThemeServer({
    root: new URL("../packages/tradesman-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const gateway = await listen(t, createHomeServicesSite({
    siteOrigin: site, theme: themeOrigin, forms: services.forms_builder,
    bookings: services.bookings, reviews: services.reviews_testimonials,
  }));
  const homepage = await fetch(gateway);
  const html = await homepage.text();
  assert.equal(homepage.status, 200);
  assert.match(html, /Northline Weatherproofing/u);
  assert.match(html, /href="\/forms\/service-inquiry"/u);
  assert.match(html, /href="\/book"/u);

  async function send(service, path, body, bearer) {
    return fetch(service + path, {
      method: body ? "POST" : "GET",
      headers: { ...(body && { "Content-Type": "application/json" }),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : body ? { Origin: site } : {}) },
      ...(body && { body: JSON.stringify(body) }),
    });
  }
  const form = await send(services.forms_builder, "/v1/admin/forms", quoteForm, secret("forms"));
  assert.equal(form.status, 200, await form.text());
  const quote = await fetch(gateway + "/forms/service-inquiry");
  assert.equal(quote.status, 200);
  assert.match(await quote.text(), /assets\/forms\.mjs/u);
  const quoteDefinition = await (await fetch(gateway + "/v1/forms/service-inquiry")).json();
  assert.equal(quoteDefinition.fields.find(item => item.key === "consent").label, "I agree to be contacted about this quote.");
  const leadReport = async () => (await request("/v1/abilities/plugin-lead_manager/leads-status/run", { payload: { input: {} } })).result;
  const crmReport = async () => (await request("/v1/abilities/plugin-crm/crm-status/run", { payload: { input: {} } })).result;
  const submit = (email, consent) => send(gateway, "/v1/forms/service-inquiry/submissions", {
    revision: 1, website: "", values: { name: "Fixture homeowner", email, message: "Please quote a fictional roofing job.", consent },
  });
  async function sent(email) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const inbox = await send(services.forms_builder, "/v1/admin/inbox", null, secret("forms"));
      const { items } = await inbox.json();
      const settled = items.find(item => item.values.email === email && item.notification === "sent");
      if (settled) return notifications.find(item => JSON.parse(item.body).data.id === settled.id);
      await delay(50);
    }
    assert.fail("The signed quote notification did not settle");
  }
  const declined = await submit("private-inbox-only@example.test", false);
  assert.equal(declined.status, 202, await declined.text());
  await sent("private-inbox-only@example.test");
  assert.equal((await leadReport()).leads, 0);
  assert.equal((await crmReport()).contacts, 0);
  const acceptedQuote = await submit("consented-homeowner@example.test", true);
  assert.equal(acceptedQuote.status, 202, await acceptedQuote.text());
  const notification = await sent("consented-homeowner@example.test");
  assert.ok(!notification.body.includes("consented-homeowner") && !notification.body.includes("fictional roofing job"));
  assert.equal((await leadReport()).leads, 1);
  assert.equal((await crmReport()).contacts, 1);
  const replay = await fetch(bridge + "/forms/submitted", {
    method: "POST", headers: notification.headers, body: notification.body,
  });
  assert.equal(replay.status, 204);
  const forged = await fetch(bridge + "/forms/submitted", {
    method: "POST", headers: { ...notification.headers, "x-kujo-signature": "sha256=" + "0".repeat(64) }, body: notification.body,
  });
  assert.equal(forged.status, 401);
  assert.equal((await crmReport()).contacts, 1);

  const booking = await fetch(gateway + "/book");
  assert.equal(booking.status, 200);
  assert.match(await booking.text(), /Book/u);
  const response = await fetch(gateway + "/v1/availability?" + new URLSearchParams({
    service: "home-consultation", staff: "harper", date: "2026-02-09",
  }));
  const { slots } = await response.json();
  assert.equal(response.status, 200);
  assert.ok(slots.length);
  async function browserForm(path, body, origin = site) {
    return fetch(gateway + path, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(body) });
  }
  const booked = await browserForm("/v1/bookings", {
    request_id: randomUUID(), service_id: "home-consultation", staff_id: "harper", starts_at: slots[0].starts_at,
    customer: "Sample Homeowner", email: "fixture@example.test", consent: "true",
  });
  const confirmation = await booked.text();
  assert.equal(booked.status, 201, confirmation);
  assert.match(confirmation, /Booking confirmed/u);
  const moveLink = new URL(/href="([^"]+)">Change time/u.exec(confirmation)[1].replaceAll("&amp;", "&"));
  const movePage = await fetch(gateway + moveLink.pathname + moveLink.search + "&zone=America%2FLos_Angeles");
  assert.equal(movePage.status, 200);
  assert.match(await movePage.text(), /Your time/u);
  const move = {...Object.fromEntries(moveLink.searchParams),expected_start:slots[0].starts_at,starts_at:slots.at(-1).starts_at};
  const moved = await browserForm("/reschedule", move);
  assert.equal(moved.status, 200, await moved.text());
  assert.equal((await browserForm("/reschedule", move)).status,409);
  const cancelLink = new URL(/href="([^"]+)">Manage cancellation/u.exec(confirmation)[1].replaceAll("&amp;", "&"));
  assert.equal(cancelLink.origin, site);
  assert.equal(cancelLink.pathname, "/cancel");
  const cancellationPage = await fetch(gateway + cancelLink.pathname + cancelLink.search);
  assert.equal(cancellationPage.status, 200);
  assert.match(await cancellationPage.text(), /Confirm cancellation/u);
  assert.equal(cancellationPage.headers.get("cache-control"), "no-store");
  assert.equal(cancellationPage.headers.get("referrer-policy"), "no-referrer");
  const cancellation = Object.fromEntries(cancelLink.searchParams);
  const crossSite = await browserForm("/cancel", cancellation, "https://other.example.test");
  assert.equal(crossSite.status, 403);
  await crossSite.body.cancel();
  const invalid = await browserForm("/cancel", { ...cancellation, token: "a".repeat(43) });
  assert.equal(invalid.status, 404);
  await invalid.body.cancel();
  const cancelled = await browserForm("/cancel", cancellation);
  assert.equal(cancelled.status, 200);
  assert.match(await cancelled.text(), /Booking cancelled/u);
  const again = await fetch(gateway + "/v1/availability?" + new URLSearchParams({
    service: "home-consultation", staff: "harper", date: "2026-02-09",
  }));
  assert.ok((await again.json()).slots.some(slot => slot.starts_at === slots[0].starts_at));

  const collection = await send(services.reviews_testimonials, "/v1/admin/collections",
    { key: "service-reviews", label: "Service testimonials" }, secret("reviews"));
  assert.equal(collection.status, 201, await collection.text());
  const words = "Our fictional service-visit fixture arrived at the announced time.";
  const review = await send(gateway, "/v1/reviews/service-reviews", { author: "Fixture reviewer",
    title: "Fixture visit", body: words, rating: 5, publishConsent: true, testimonialConsent: true, website: "" });
  assert.equal(review.status, 202, await review.text());
  assert.doesNotMatch(await (await fetch(gateway + "/testimonials/service-reviews")).text(), /fictional service-visit fixture/u);
  const inbox = await send(services.reviews_testimonials, "/v1/admin/inbox", null, secret("reviews"));
  const { items: [entry] } = await inbox.json();
  const reviewed = await send(services.reviews_testimonials, "/v1/admin/inbox/" + entry.id,
    { status: "approved", testimonial: true }, secret("reviews"));
  assert.equal(reviewed.status, 200, await reviewed.text());
  assert.match(await (await fetch(gateway + "/testimonials/service-reviews")).text(), /fictional service-visit fixture/u);
});
