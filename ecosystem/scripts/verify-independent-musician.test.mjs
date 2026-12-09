import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createSiteGateway } from "../blueprints/site-gateway.mjs";
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";
import { createCommerceServer } from "../packages/commerce/src/server.mjs";
import { theme } from "../packages/backstage-theme/app/theme.mjs";
import { kit } from "../packages/backstage-theme/kit.mjs";

const site = "https://music.example";
const eventsBearer = "music-fixture-events-status-only";
const mailBearer = "music-fixture-newsletter-status-only";
const paymentsBearer = "music-fixture-commerce-payments-only";

test("B05 serves its discography, routed concert schedule, merchandise and newsletter", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const input = await loadBlueprint(join(repository, "ecosystem/blueprints/independent-musician/blueprint.json"));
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
  const gateway = await listen(t, createSiteGateway({ siteOrigin: site, theme: front, routes: [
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
});
