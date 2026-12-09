import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createSiteGateway } from "../blueprints/site-gateway.mjs";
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
  const input = await loadBlueprint(join(repository, "ecosystem/blueprints/home-services-business/blueprint.json"));
  const accepted = await install(env, "tradesman", "tradesman-theme", "theme");
  await patch(base, env, "/v1/themes/" + accepted.extension.id, {
    status: "active", config: { package_manifest: accepted.manifest, package: accepted.package, storage: accepted.storage,
      settings: { ...accepted.manifest.defaults, ...input.value.theme.settings } },
  });
  const forms = createFormsServer({ origin: site, adminBearer: secret("forms"), databasePath: join(scratch, "forms.sqlite") });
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
  const routes = [
    ["/forms/service-inquiry", "forms_builder", "GET"],
    ["/v1/forms/service-inquiry", "forms_builder", "GET"],
    ["/v1/forms/service-inquiry/submissions", "forms_builder", "POST"],
    ...["forms.css","forms.mjs","form.mjs"].map(asset => ["/assets/" + asset, "forms_builder", "GET"]),
    ["/book", "bookings", "GET"], ["/v1/availability", "bookings", "GET"],
    ["/v1/bookings", "bookings", "POST"], ["/testimonials/service-reviews", "reviews_testimonials", "GET"],
    ["/v1/reviews/service-reviews", "reviews_testimonials", "POST"],
  ].map(([path, service, method]) => ({ path, targetPath: path, service: services[service], methods: [method] }));
  const gateway = await listen(t, createSiteGateway({ siteOrigin: site, theme: themeOrigin, routes }));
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
  const form = await send(services.forms_builder, "/v1/admin/forms", { key: "service-inquiry", revision: 0, definition: {
    label: "Request a service quote", published: true, fields: [
      { key: "email", label: "Email", type: "email", required: true },
    ],
  } }, secret("forms"));
  assert.equal(form.status, 200, await form.text());
  const quote = await fetch(gateway + "/forms/service-inquiry");
  assert.equal(quote.status, 200);
  await quote.body?.cancel();
  const inquiry = await send(gateway, "/v1/forms/service-inquiry/submissions",
    { revision: 1, website: "", values: { email: "fixture@example.test" } });
  assert.equal(inquiry.status, 202, await inquiry.text());

  const booking = await fetch(gateway + "/book");
  assert.equal(booking.status, 200);
  assert.match(await booking.text(), /Book/u);
  const response = await fetch(gateway + "/v1/availability?" + new URLSearchParams({
    service: "home-consultation", staff: "harper", date: "2026-02-09",
  }));
  const { slots } = await response.json();
  assert.equal(response.status, 200);
  assert.ok(slots.length);
  const booked = await send(gateway, "/v1/bookings", {
    request_id: randomUUID(), service_id: "home-consultation", staff_id: "harper", starts_at: slots[0].starts_at,
    customer: "Sample Homeowner", email: "fixture@example.test", consent: true,
  });
  assert.equal(booked.status, 201, await booked.text());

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
