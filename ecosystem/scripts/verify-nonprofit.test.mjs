import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createDonationsServer } from "../packages/donations/src/server.mjs";
import { createEventsServer } from "../packages/events/src/server.mjs";
import { createNewsletterServer } from "../packages/newsletter/src/server.mjs";
import { createPrivacyServer } from "../packages/privacy-manager/src/server.mjs";
import { kit } from "../packages/cause-theme/kit.mjs";
import { theme } from "../packages/cause-theme/app/theme.mjs";
import campaigns from "../packages/donations/fixtures/campaigns.json" with { type: "json" };

const siteOrigin = "https://fresh-route.example";
const donationsSite = "https://donations.fresh-route.example";
const secret = name => "isolated-nonprofit-fixture-" + name;

test("B09 renders a nonprofit with its separately hosted sandbox donation campaign", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, { CMS_SITE_URL: siteOrigin });
  const input = await loadBlueprint(join(repository, "ecosystem/blueprints/nonprofit-organization/blueprint.json"));
  const themeRelease = await install(env, "cause", "cause-theme", "theme");
  await patch(base, env, "/v1/themes/" + themeRelease.extension.id, {
    status: "active", config: { package_manifest: themeRelease.manifest, package: themeRelease.package, storage: themeRelease.storage,
      settings: { ...themeRelease.manifest.defaults, ...input.value.theme.settings },
    },
  });
  const donations = createDonationsServer({
    siteUrl: donationsSite, campaignSource: campaigns, databasePath: join(scratch, "donations.sqlite"),
    paymentsOrigin: "http://127.0.0.1:9", checkoutBearer: secret("checkout"), settlementBearer: secret("settlement"), adminBearer: secret("admin"),
  });
  const services = {
    donations: await listen(t, donations.server),
    events: await listen(t, createEventsServer({
      cmsOrigin: base, statusBearer: secret("events"), databasePath: join(scratch, "events.sqlite"),
    })),
    newsletter: await listen(t, createNewsletterServer({
      cmsOrigin: base, publicOrigin: siteOrigin, adminBearer: secret("newsletter"), linkSecret: secret("news-links"),
      databasePath: ":memory:", workerSeconds: 0, deliver: async () => ({ id: "nonprofit-mail-fixture" }),
    })),
    privacy_manager: await listen(t, createPrivacyServer({
      cmsOrigin: base, statusBearer: secret("privacy"), retentionSecret: secret("privacy-retention"), databasePath: join(scratch, "privacy.sqlite"),
    })),
  };
  t.after(() => donations.close());
  const plugins = input.value.plugins.filter(item => item.required);
  await Promise.all(plugins.map(item => install(env, item.key, item.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const item of plugins) {
    const plugin = records.find(row => row.plugin_key === item.key);
    await patch(base, env, "/v1/plugins/" + plugin.id, {
      status: "active",
      ...(services[item.key] && { config: { ...JSON.parse(plugin.config_json), settings: { service_url: services[item.key] } } }),
    });
  }
  const first = await applyBlueprint(input, request, env);
  assert.equal(first.blocked, false, JSON.stringify(first));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);
  const frontend = await listen(t, kit.createThemeServer({
    root: new URL("../packages/cause-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin,
  }));
  const landing = await fetch(frontend).then(response => response.text());
  assert.match(landing, /Fresh Route Cooperative/u);
  const donate = /href="([^"]+)">Donate<\/a>/u.exec(landing)?.[1];
  assert.equal(donate, donationsSite + "/campaigns/community-garden");
  const campaign = await fetch(services.donations + new URL(donate).pathname);
  assert.equal(campaign.status, 200);
  assert.match(await campaign.text(), /Community garden supplies/u);
  const program = await fetch(frontend + "/program/bike-pantry");
  assert.equal(program.status, 200);
  assert.match(await program.text(), /Bike pantry delivery/u);
  const event = await fetch(services.events + "/v1/events/community-garden-day");
  assert.equal(event.status, 200);
  assert.equal((await event.json()).capacity, 30);
  const evidence = await promisify(execFile)(process.execPath, ["ecosystem/packages/donations/scripts/verify-payments.mjs"], {
    cwd: repository, env: { ...process.env, PAYMENTS_SOURCE: join(repository, "ecosystem/packages/payments/src/server.mjs") },
  });
  assert.match(evidence.stdout, /signed settlement, private receipt, replay and late-payment review/u);
});
