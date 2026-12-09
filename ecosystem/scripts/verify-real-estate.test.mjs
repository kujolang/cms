import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createFormsLeadBridge } from "../blueprints/forms-lead-bridge.mjs";
import { createSiteGateway } from "../blueprints/site-gateway.mjs";
import { createCrmServer } from "../packages/crm/src/server.mjs";
import { createFormsServer } from "../packages/forms-builder/src/server.mjs";
import { createLeadServer } from "../packages/lead-manager/src/server.mjs";
import { searchListings } from "../packages/directories/src/index.mjs";
import listingConfiguration from "../packages/directories/examples/properties.json" with { type: "json" };
import { theme } from "../packages/estate-theme/app/theme.mjs";
import { kit } from "../packages/estate-theme/kit.mjs";

const site = "https://real-estate.example";
const formsOrigin = site;
const webhook = "https://bridge.real-estate.example/forms/submitted";
const secret = name => "isolated-real-estate-fixture-" + name;
const credentials = {
  crm: secret("crm-admin"), lead: secret("lead-status"), forms: secret("form-admin"),
  crmIntake: secret("crm-intake"), leadIntake: secret("lead-forms-intake"), projection: secret("forms-projection"),
  signing: secret("metadata-signature"),
};

test("B08 serves typed properties and routes a consented hosted form through CRM", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, {
    CMS_SITE_URL: site,
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_CRM_BEARER: credentials.crm,
    CMS_PLUGIN_LEAD_MANAGER_BEARER: credentials.lead,
    CMS_PLUGIN_FORMS_BUILDER_BEARER: credentials.forms,
  });
  const archive = process.env.B08_BLUEPRINT_ARCHIVE_DIR;
  const input = await loadBlueprint(join(archive ?? join(repository, "ecosystem/blueprints/real-estate-agency"), "blueprint.json"));
  const startBridge = archive ? (await import(pathToFileURL(join(archive, "runtime/forms-lead-bridge.mjs")))).createFormsLeadBridge : createFormsLeadBridge;
  const startGateway = archive ? (await import(pathToFileURL(join(archive, "runtime/site-gateway.mjs")))).createSiteGateway : createSiteGateway;
  const instance = await install(env, "estate", "estate-theme", "theme");
  await patch(base, env, "/v1/themes/" + instance.extension.id, {
    status: "active",
    config: { package_manifest: instance.manifest, package: instance.package, storage: instance.storage,
      settings: { ...instance.manifest.defaults, ...input.value.theme.settings } },
  });

  const services = {};
  services.crm = await listen(t, createCrmServer({
    cmsOrigin: base, databasePath: join(scratch, "crm.sqlite"),
    statusBearer: credentials.crm, ingestBearer: credentials.crmIntake, receiptSecret: secret("crm-receipts"),
  }));
  services.lead_manager = await listen(t, createLeadServer({
    cmsOrigin: base, crmOrigin: services.crm, publicOrigin: site, databasePath: join(scratch, "leads.sqlite"),
    statusBearer: credentials.lead, crmBearer: credentials.crmIntake, formsBearer: credentials.leadIntake,
    receiptSecret: secret("lead-receipts"),
  }));

  let bridgeUrl;
  const deliveryAttempts = [];
  const form = createFormsServer({
    origin: formsOrigin, adminBearer: credentials.forms, databasePath: join(scratch, "forms.db"),
    integrationBearer: credentials.projection, notificationUrl: webhook, notificationKey: credentials.signing,
    integrationProjection: {
      "property-inquiry": {
        1: { name: "name", email: "email", message: "message", consent: "consent", consent_version: "property_v1" },
      },
    },
    fetchImpl: async (url, options) => {
      assert.equal(url, webhook);
      deliveryAttempts.push(options);
      return fetch(bridgeUrl + "/forms/submitted", options);
    },
  });
  services.forms_builder = await listen(t, form.server);
  t.after(() => form.close());
  const bridgeResponses = [];
  bridgeUrl = await listen(t, startBridge({
    forms: services.forms_builder, leads: services.lead_manager,
    signingKey: credentials.signing, formsBearer: credentials.projection, leadBearer: credentials.leadIntake,
    formKeys: ["property-inquiry"],
    fetcher: async (url, options) => {
      const response = await fetch(url, options);
      const report = { path: new URL(url).pathname, status: response.status };
      if (!response.ok) report.error = (await response.clone().json()).error;
      bridgeResponses.push(report);
      return response;
    },
  }));

  const dependencies = input.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.map(item => install(env, item.key, item.key.replaceAll("_", "-"), "plugin")));
  const installed = (await request("/v1/plugins")).items;
  for (const item of dependencies) {
    const record = installed.find(row => row.plugin_key === item.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[item.key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[item.key] } } }),
    });
  }
  const imported = await applyBlueprint(input, request, env);
  assert.equal(imported.blocked, false, JSON.stringify(imported));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);

  const frontend = await listen(t, kit.createThemeServer({
    root: new URL("../packages/estate-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const paths = [
    ["/forms/property-inquiry", "GET"], ["/v1/forms/property-inquiry", "GET"],
    ["/v1/forms/property-inquiry/submissions", "POST"],
    ...["forms.css","forms.mjs","form.mjs"].map(asset => ["/assets/" + asset, "GET"]),
  ];
  const gateway = await listen(t, startGateway({ siteOrigin: site, theme: frontend,
    routes: paths.map(([path, method]) => ({ path, targetPath: path, service: services.forms_builder, methods: [method] })),
  }));
  const homepage = await fetch(gateway);
  assert.equal(homepage.status, 200);
  const rendered = await homepage.text();
  assert.match(rendered, /Juniper Street Realty/u);
  assert.match(rendered, /href="\/forms\/property-inquiry"/u);
  const listing = await fetch(frontend + "/property/ashwood-court");
  assert.equal(listing.status, 200);
  assert.match(await listing.text(), /21 Ashwood Court/u);
  const properties = await request("/v1/entries?content_type=property&status=published");
  const twoBedrooms = searchListings(properties.items, listingConfiguration, { field: "bedrooms", value: 2 });
  assert.deepEqual(twoBedrooms.items.map(row => row.slug), ["ashwood-court"]);

  async function forms(path, payload, operator = false) {
    return fetch((operator ? services.forms_builder : gateway) + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(operator ? { Authorization: `Bearer ${credentials.forms}` } : { Origin: formsOrigin }) },
      body: JSON.stringify(payload),
    });
  }
  const created = await forms("/v1/admin/forms", { key: "property-inquiry", revision: 0, definition: {
    label: "Request a viewing", published: true,
    fields: [
      { key: "name", type: "text", label: "Name", required: true },
      { key: "email", type: "email", label: "Email", required: true },
      { key: "message", type: "textarea", label: "Message", required: true },
      { key: "consent", type: "checkbox", label: "I agree to be contacted about this request.", required: true },
    ],
  } }, true);
  assert.equal(created.status, 200, await created.text());
  const payload = { revision: 1, website: "", values: {
    name: "Fixture Reader", email: "property-reader@example.test", message: "Please send a viewing time.", consent: true,
  } };
  const inquiry = await fetch(gateway + "/forms/property-inquiry");
  assert.equal(inquiry.status, 200);
  await inquiry.body?.cancel();
  const submitted = await forms("/v1/forms/property-inquiry/submissions", payload);
  assert.equal(submitted.status, 202, await submitted.text());
  let pendingCount = 0;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const status = await fetch(services.lead_manager + "/v1/status", { headers: { Authorization: `Bearer ${credentials.lead}` } });
    const value = await status.json();
    pendingCount = value.total ?? value.leads ?? value.new;
    if (pendingCount === 1) break;
    await delay(100);
  }
  assert.equal(pendingCount, 1, JSON.stringify({ deliveryAttempts: deliveryAttempts.length, bridgeResponses }));
  assert.equal(deliveryAttempts.length, 1);
  const notification = JSON.parse(deliveryAttempts[0].body);
  assert.ok(!deliveryAttempts[0].body.includes(payload.values.email));
  assert.equal(notification.data.form_key, "property-inquiry");

  const withoutScope = await fetch(services.forms_builder + "/v1/integrations/leads/" + notification.data.id, {
    headers: { Authorization: `Bearer ${credentials.forms}` },
  });
  assert.equal(withoutScope.status, 401);
  await withoutScope.body?.cancel();
  const replay = await fetch(bridgeUrl + "/forms/submitted", {
    method: "POST", headers: deliveryAttempts[0].headers, body: deliveryAttempts[0].body,
  });
  assert.equal(replay.status, 204);
  const badProof = await fetch(bridgeUrl + "/forms/submitted", {
    method: "POST", headers: { ...deliveryAttempts[0].headers, "x-kujo-signature": "sha256=" + "0".repeat(64) }, body: deliveryAttempts[0].body,
  });
  await badProof.body?.cancel();
  assert.equal(badProof.status, 401);
  const crm = await request("/v1/abilities/plugin-crm/crm-status/run", { payload: { input: {} } });
  assert.equal(crm.result.contacts, 1);
});
