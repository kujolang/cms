import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { applyBlueprint, planBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createSiteGateway } from "../blueprints/site-gateway.mjs";
import { theme } from "../packages/editorial-theme/app/theme.mjs";
import { kit } from "../packages/editorial-theme/kit.mjs";
import { auditSite } from "../packages/seo-toolkit/src/index.mjs";
import { jsonLdScript } from "../packages/schema-builder/src/index.mjs";
import { createSearchServer } from "../packages/search/src/server.mjs";
import { createEditorialServer } from "../packages/editorial-workflow/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";

const publisher = "https://magazine.example";
const mailSite = publisher;
const searchSecret = "magazine-search-fixture-secret-only";
const editorialSecret = "magazine-editorial-fixture-secret-only";
const newsletterSecret = "magazine-newsletter-fixture-secret-only";
const linkSecret = "magazine-sandbox-link-signing-fixture-only";


test("B01 imports and serves the complete publication with its versioned extensions", { timeout: 60000 }, async t => {
  const { base, request, env } = await fixtureCms(t, {
    CMS_SITE_URL: publisher,
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_SEARCH_BEARER: searchSecret,
    CMS_PLUGIN_EDITORIAL_WORKFLOW_BEARER: editorialSecret,
    CMS_PLUGIN_NEWSLETTER_BEARER: newsletterSecret,
  });
  const input = await loadBlueprint(join(repository, "ecosystem/blueprints/online-magazine/blueprint.json"));
  const early = (await planBlueprint(input, request, env)).summary;
  assert.equal(early.blocked, true);

  const approved = await install(env, "editorial", "editorial-theme", "theme");
  const installedTheme = await request("/v1/themes/active");
  assert.notEqual(installedTheme.theme_key, "editorial");
  const data = {
    package_manifest: approved.manifest,
    package: approved.package,
    storage: approved.storage,
    settings: { ...approved.manifest.defaults, ...input.value.theme.settings },
  };
  await patch(base, env, "/v1/themes/" + approved.extension.id, { config: data, status: "active" });

  const connectors = {
    editorial_workflow: await listen(t, createEditorialServer({ cmsOrigin: base, databasePath: ":memory:", serviceBearer: editorialSecret })),
  };
  const mail = [];
  connectors.newsletter = await listen(t, createNewsletterServer({
    cmsOrigin: base, publicOrigin: mailSite, databasePath: ":memory:", linkSecret, adminBearer: newsletterSecret,
    workerSeconds: 0, deliver: async message => { mail.push(message); return { id: "fixture-message-" + mail.length }; },
  }));
  const search = createSearchServer({ cmsOrigin: base, siteOrigin: publisher, adminBearer: searchSecret, metricsPath: ":memory:" });

  const pluginNames = input.value.plugins.filter(item => item.required).map(item => item.key);
  await Promise.all(pluginNames.map(key => install(env, key, key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const key of pluginNames) {
    const plugin = records.find(item => item.plugin_key === key);
    await patch(base, env, "/v1/plugins/" + plugin.id, {
      status: "active",
      ...(connectors[key] && { config: {
        ...JSON.parse(plugin.config_json), settings: { service_url: connectors[key] },
      } }),
    });
  }
  const result = await applyBlueprint(input, request, env);
  assert.equal(result.blocked, false, JSON.stringify(result));
  assert.ok(result.applied.length > 5);
  const second = await applyBlueprint(input, request, env);
  assert.deepEqual(second.applied, []);

  const frontend = await listen(t, kit.createThemeServer({
    root: new URL("../packages/editorial-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: publisher,
  }));
  const gateway = await listen(t, createSiteGateway({
    siteOrigin: publisher, theme: frontend, routes: [
      { path: "/newsletter/subscribe", targetPath: "/subscribe", service: connectors.newsletter, methods: ["GET","POST"] },
      { path: "/confirm", targetPath: "/confirm", service: connectors.newsletter, methods: ["GET","POST"] },
      { path: "/unsubscribe", targetPath: "/unsubscribe", service: connectors.newsletter, methods: ["GET","POST"] },
    ],
  }));
  const home = await fetch(gateway);
  assert.equal(home.status, 200);
  const landing = await home.text();
  assert.match(landing, /Breakwater Quarterly/u);
  assert.match(landing, /The third watch at Plover Point/u);
  assert.match(landing, /href="\/newsletter\/subscribe"/u);
  const issue = await fetch(frontend + "/issue/spring-issue");
  assert.equal(issue.status, 200);
  assert.match(await issue.text(), /A library that lends binoculars/u);
  const story = await request("/v1/entries/by-slug/article/third-watch");
  const metadata = JSON.parse(story.meta_json);
  const media = await fetch(frontend + metadata.cover_image);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get("content-type"), "image/webp");
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), input.assets.get("hero"));
  assert.match(jsonLdScript(metadata.structured_data, publisher), /Plover Point/u);
  assert.ok((await auditSite({ cmsOrigin: base, siteOrigin: publisher })).pages.some(row => row.path === "/article/third-watch"));

  const searchBase = await listen(t, search);
  const searchPlugin = records.find(item => item.plugin_key === "search");
  await patch(base, env, "/v1/plugins/" + searchPlugin.id, {
    config: { ...JSON.parse(searchPlugin.config_json), settings: { service_url: searchBase } },
  });
  let healthy = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const ready = await fetch(searchBase + "/health");
    await ready.body.cancel();
    if (ready.ok) { healthy = true; break; }
    await delay(100);
  }
  assert.equal(healthy, true);
  const searched = await fetch(searchBase + "/v1/search?" + new URLSearchParams({ q: "plover point" }));
  assert.equal(searched.status, 200);
  assert.ok((await searched.json()).results.some(item => item.id === "article:third-watch"));

  const workflow = await request("/v1/abilities/plugin-editorial_workflow/editorial-status/run", { payload: { input: {} } });
  assert.equal(workflow.receipt.status, "succeeded");
  const signupPage = await fetch(gateway + "/newsletter/subscribe");
  assert.equal(signupPage.status, 200);
  assert.match(await signupPage.text(), /Send confirmation/u);
  const subscribed = await fetch(gateway + "/newsletter/subscribe", {
    method: "POST", headers: { Origin: mailSite, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "magazine-reader@example.test", segment: "general", consent: true }),
  });
  await subscribed.body.cancel();
  assert.equal(subscribed.status, 202);
  const worked = await fetch(connectors.newsletter + "/v1/work", {
    method: "POST", headers: { Authorization: `Bearer ${newsletterSecret}`, "Content-Type": "application/json" }, body: "{}",
  });
  await worked.body.cancel();
  assert.equal(worked.status, 200);
  assert.equal(mail.length, 1);
  const token = new URL(mail[0].text.match(/https:[^\s]+/u)[0]).searchParams.get("token");
  const confirmed = await fetch(gateway + "/confirm", {
    method: "POST", headers: { Origin: mailSite, "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  });
  await confirmed.body.cancel();
  assert.equal(confirmed.status, 200);
  const newsletter = await request("/v1/abilities/plugin-newsletter/newsletter-status/run", { payload: { input: {} } });
  assert.equal(newsletter.result.active, 1);
});
