import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createSiteGateway } from "../blueprints/site-gateway.mjs";
import { analyticsServer } from "../packages/analytics/src/server.mjs";
import { campaignLink, campaignReport } from "../packages/campaign-manager/src/index.mjs";
import { createTemplateServer } from "../packages/content-templates/src/server.mjs";
import { createFormsServer } from "../packages/forms-builder/src/server.mjs";
import { theme } from "../packages/launchpad-theme/app/theme.mjs";
import { kit } from "../packages/launchpad-theme/kit.mjs";
import { auditSite } from "../packages/seo-toolkit/src/index.mjs";

const site = "https://software.example";
const formsOrigin = site;
const formsBearer = "forms-builder-software-fixture-bearer";
const analyticsBearer = "analytics-software-site-fixture-bearer";
const templateBearer = "content-template-software-fixture-key";

test("B07 publishes software pages and exercises campaign attribution, analytics and guarded forms", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, {
    CMS_SITE_URL: site,
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_FORMS_BUILDER_BEARER: formsBearer,
    CMS_PLUGIN_ANALYTICS_BEARER: analyticsBearer,
    CMS_PLUGIN_CONTENT_TEMPLATES_BEARER: templateBearer,
  });
  const input = await loadBlueprint(join(repository, "ecosystem/blueprints/software-company/blueprint.json"));
  const main = await install(env, "launchpad", "launchpad-theme", "theme");
  const { extension, ...config } = main;
  delete config.kind;
  delete config.manifest;
  await patch(base, env, "/v1/themes/" + extension.id, { status: "active", config: {
    ...config, package_manifest: main.manifest, settings: { ...main.manifest.defaults, ...input.value.theme.settings },
  } });

  const application = createFormsServer({ origin: formsOrigin, adminBearer: formsBearer, databasePath: join(scratch, "forms.db") });
  const services = {
    forms_builder: await listen(t, application.server),
    analytics: await listen(t, analyticsServer({
      siteOrigin: site, adminBearer: analyticsBearer, databasePath: ":memory:",
      allowedPaths: ["/page/software-company-about"], allowedEvents: ["page_view", "demo_request"], allowedCampaigns: ["spring-launch"],
    })),
    content_templates: await listen(t, createTemplateServer({ bearer: templateBearer })),
  };
  const required = input.value.plugins.filter(plugin => plugin.required);
  const plugins = await Promise.all(required.map(plugin => install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const installed = (await request("/v1/plugins")).items;
  for (const plugin of plugins) {
    const key = plugin.manifest.key;
    const record = installed.find(item => item.plugin_key === key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[key] } } }),
    });
  }
  const imported = await applyBlueprint(input, request, env);
  assert.equal(imported.blocked, false, JSON.stringify(imported));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);

  const frontend = await listen(t, kit.createThemeServer({
    root: new URL("../packages/launchpad-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const gateway = await listen(t, createSiteGateway({
    siteOrigin: site, theme: frontend, routes: [
      { path: "/forms/software-demo", targetPath: "/forms/software-demo", service: services.forms_builder, methods: ["GET","HEAD"] },
      { path: "/v1/forms/software-demo", targetPath: "/v1/forms/software-demo", service: services.forms_builder, methods: ["GET"] },
      { path: "/v1/forms/software-demo/submissions", targetPath: "/v1/forms/software-demo/submissions", service: services.forms_builder, methods: ["POST"] },
      ...["forms.css","forms.mjs","form.mjs"].map(file => ({
        path: "/assets/" + file, targetPath: "/assets/" + file, service: services.forms_builder, methods: ["GET","HEAD"],
      })),
    ],
  }));
  const home = await fetch(gateway);
  assert.equal(home.status, 200);
  const homeHtml = await home.text();
  assert.match(homeHtml, /Switchyard Metrics/u);
  assert.match(homeHtml, /href="\/forms\/software-demo"/u);
  const page = await fetch(frontend + "/page/software-company-about");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /About Switchyard Metrics/u);
  assert.ok((await auditSite({ cmsOrigin: base, siteOrigin: site })).pages.some(row => row.path === "/page/software-company-about"));

  const form = await fetch(services.forms_builder + "/v1/admin/forms", {
    method: "POST", headers: { Authorization: `Bearer ${formsBearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "software-demo", revision: 0, definition: {
      label: "Request a demo", published: true, fields: [
        { key: "email", type: "email", label: "Work email", required: true },
        { key: "project_type", type: "select", label: "Project type", required: true, options: ["Team", "Individual"] },
        { key: "company", type: "text", label: "Company", required: true, when: { field: "project_type", equals: "Team" } },
      ],
    } }),
  });
  assert.equal(form.status, 200);
  assert.equal((await form.json()).revision, 1);
  const formPage = await fetch(gateway + "/forms/software-demo");
  assert.equal(formPage.status, 200);
  assert.match(formPage.headers.get("content-type"), /^text\/html/u);
  await formPage.body.cancel();
  const opened = await fetch(gateway + "/v1/forms/software-demo");
  assert.equal((await opened.json()).key, "software-demo");
  const submitted = await fetch(gateway + "/v1/forms/software-demo/submissions", {
    method: "POST", headers: { Origin: formsOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ revision: 1, website: "", values: { email: "fixture@example.test", project_type: "Team", company: "Demo Studio" } }),
  });
  await submitted.body.cancel();
  assert.equal(submitted.status, 202);
  const inbox = await fetch(services.forms_builder + "/v1/admin/inbox?form=software-demo", {
    headers: { Authorization: `Bearer ${formsBearer}` },
  });
  assert.equal(inbox.status, 200);
  assert.match(await inbox.text(), /Demo Studio/u);

  const campaign = {
    key: "spring-launch", name: "Spring launch", landing: "/page/software-company-about",
    source: "updates", medium: "email", conversion_event: "demo_request",
  };
  assert.match(campaignLink(campaign, site), /utm_campaign=spring-launch/u);
  for (const event of ["page_view", campaign.conversion_event]) {
    const tracked = await fetch(services.analytics + "/v1/events", {
      method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
      body: JSON.stringify({ event, path: campaign.landing, campaign: campaign.key }),
    });
    await tracked.body?.cancel();
    assert.equal(tracked.status, 204);
  }
  const analytics = await request("/v1/abilities/plugin-analytics/analytics-report/run", { payload: { input: {} } });
  assert.equal(campaignReport(campaign, analytics.result).conversions, 1);
  const blocked = await fetch(gateway + "/v1/admin/inbox", { headers: { Authorization: `Bearer ${formsBearer}` } });
  assert.equal(blocked.status, 404);
  await blocked.body?.cancel();
  const templatesHealth = await fetch(services.content_templates + "/health");
  assert.equal(templatesHealth.status, 200);
  assert.deepEqual(await templatesHealth.json(), { ready: true });
});
