import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { analyticsServer } from "../packages/analytics/src/server.mjs";
import { campaignLink, campaignReport } from "../packages/campaign-manager/src/index.mjs";
import { createTemplateWorkflow } from "../packages/content-templates/src/cms.mjs";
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
  const archive = process.env.B07_BLUEPRINT_ARCHIVE_DIR;
  const source = archive ?? join(repository, "ecosystem/blueprints/software-company");
  const runtime = archive ? pathToFileURL(join(archive, "runtime/software-company-site.mjs")).href :
    new URL("../blueprints/software-company-site.mjs", import.meta.url).href;
  const { createSoftwareCompanySite } = await import(runtime);
  const input = await loadBlueprint(join(source, "blueprint.json"));
  const json = async path => JSON.parse(await readFile(path, "utf8"));
  const { campaign } = await json(join(source, "software-site.example.json"));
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
      allowedPaths: [campaign.landing], allowedEvents: ["page_view", campaign.conversion_event], allowedCampaigns: [campaign.key],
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
  const gateway = await listen(t, createSoftwareCompanySite({
    siteOrigin: site, theme: frontend, forms: services.forms_builder, analytics: services.analytics,
    campaign, attributionSecret: "local-fixture-campaign-signing-secret-only",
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

  const demo = await json(join(source, "demo-form.example.json"));
  const form = await fetch(services.forms_builder + "/v1/admin/forms", {
    method: "POST", headers: { Authorization: `Bearer ${formsBearer}`, "Content-Type": "application/json" },
    body: JSON.stringify(demo),
  });
  assert.equal(form.status, 200);
  assert.equal((await form.json()).revision, 1);
  const formPage = await fetch(gateway + "/forms/software-demo");
  assert.equal(formPage.status, 200);
  assert.match(formPage.headers.get("content-type"), /^text\/html/u);
  await formPage.body.cancel();
  const opened = await fetch(gateway + "/v1/forms/software-demo");
  assert.equal((await opened.json()).key, "software-demo");

  const url = new URL(campaignLink(campaign, site));
  assert.equal(url.searchParams.get("utm_campaign"), campaign.key);
  const landing = gateway + url.pathname + url.search;
  const anonymous = await fetch(landing, { headers: { "sec-gpc": "1" } });
  assert.equal(anonymous.status, 200);
  assert.equal(anonymous.headers.get("set-cookie"), null);
  await anonymous.body.cancel();
  const visited = await fetch(landing);
  assert.equal(visited.status, 200);
  assert.equal(visited.headers.get("set-cookie"), null);
  assert.match(await visited.text(), /About Switchyard Metrics[\s\S]*?Allow campaign measurement/u);
  const priorAnalytics = await request("/v1/abilities/plugin-analytics/analytics-report/run", { payload: { input: {} } });
  assert.equal(campaignReport(campaign, priorAnalytics.result).landings, 0);
  const optIn = (origin, tracking = {}) => fetch(gateway + "/analytics/consent", {
    method: "POST", redirect: "manual", headers: { Origin: origin, ...tracking },
    body: new URLSearchParams({ measurement: "allow" }),
  });
  const wrongOrigin = await optIn("https://elsewhere.example.test");
  assert.equal(wrongOrigin.status, 403);
  await wrongOrigin.body?.cancel();
  const declinedByBrowser = await optIn(formsOrigin, { "Sec-GPC": "1" });
  assert.equal(declinedByBrowser.status, 303);
  assert.equal(declinedByBrowser.headers.get("set-cookie"), null);
  await declinedByBrowser.body?.cancel();
  const accepted = await optIn(formsOrigin);
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get("location"), campaign.landing);
  const cookie = accepted.headers.get("set-cookie");
  assert.match(cookie, /Path=\/v1\/forms\/software-demo\/submissions; Max-Age=900; HttpOnly; SameSite=Lax; Secure/u);
  await accepted.body?.cancel();
  const attributed = cookie.split(";", 1)[0];
  const submit = (website, tracking = {}) => fetch(gateway + "/v1/forms/software-demo/submissions", {
    method: "POST", headers: { Origin: formsOrigin, "Content-Type": "application/json", Cookie: attributed, ...tracking },
    body: JSON.stringify({ revision: 1, website, values: { email: "fixture@example.test", project_type: "Team", company: "Demo Studio" } }),
  });
  const honeypot = await submit("https://bot.invalid");
  assert.equal(honeypot.status, 202);
  assert.equal(honeypot.headers.get("set-cookie"), null);
  await honeypot.body.cancel();
  const protectedSubmission = await submit("", { DNT: "1" });
  assert.equal(protectedSubmission.status, 202);
  assert.equal(protectedSubmission.headers.get("set-cookie"), null);
  await protectedSubmission.body.cancel();
  const tampered = await submit("", { Cookie: attributed.replace(/\.[a-f0-9]{64}$/u, "." + "0".repeat(64)) });
  assert.equal(tampered.status, 202);
  assert.equal(tampered.headers.get("set-cookie"), null);
  await tampered.body.cancel();
  const conversion = await submit("");
  assert.equal(conversion.status, 202);
  assert.match(conversion.headers.get("set-cookie"), /^kujo_campaign=; .*Max-Age=0/u);
  await conversion.body.cancel();
  const inbox = await fetch(services.forms_builder + "/v1/admin/inbox?form=software-demo", {
    headers: { Authorization: `Bearer ${formsBearer}` },
  });
  assert.equal(inbox.status, 200);
  assert.match(await inbox.text(), /Demo Studio/u);

  const analytics = await request("/v1/abilities/plugin-analytics/analytics-report/run", { payload: { input: {} } });
  const report = campaignReport(campaign, analytics.result);
  assert.equal(report.landings, 1);
  assert.equal(report.conversions, 1);
  assert.doesNotMatch(JSON.stringify(analytics.result), /fixture@example|Demo Studio/u);
  const blocked = await fetch(gateway + "/v1/admin/inbox", { headers: { Authorization: `Bearer ${formsBearer}` } });
  assert.equal(blocked.status, 404);
  await blocked.body?.cancel();
  const templatesHealth = await fetch(services.content_templates + "/health");
  assert.equal(templatesHealth.status, 200);
  assert.deepEqual(await templatesHealth.json(), { ready: true });
  const templates = join(repository, "ecosystem/packages/content-templates/examples");
  const workflow = createTemplateWorkflow({ cmsOrigin: base, bearer: env.CMS_API_TOKEN });
  const definition = await json(join(templates, "launch-page.template.json"));
  const inputs = await json(join(templates, "launch-inputs.json"));
  const release = { definition, inputs, slug: "switchyard-release-announcement" };
  const preview = await workflow(release);
  assert.equal(preview.applied, false);
  const applied = await workflow({ ...release, apply: true, expectedSignature: preview.signature });
  assert.equal(applied.applied, true);
  const draft = await request("/v1/entries/by-slug/" + definition.content_type + "/" + release.slug);
  assert.equal(draft.status, "draft");
  const hidden = await fetch(base + "/v1/entries/by-slug/" + definition.content_type + "/" + release.slug);
  assert.equal(hidden.status, 404);
  await hidden.body?.cancel();
});
