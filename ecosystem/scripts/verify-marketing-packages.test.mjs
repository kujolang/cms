import assert from "node:assert/strict";
import { execFile as launch } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { fixtureCms, repository } from "../blueprints/fixture.mjs";
import { analyticsServer } from "../packages/analytics/src/server.mjs";
import { auditSite } from "../packages/seo-toolkit/src/index.mjs";
import { jsonLdScript } from "../packages/schema-builder/src/index.mjs";
import { campaignReport } from "../packages/campaign-manager/src/index.mjs";
import campaign from "../packages/campaign-manager/examples/spring.json" with { type: "json" };

const execFile = promisify(launch);
const bearer = "analytics-local-cms-integration-fixture";
const packageDir = slug => join(repository, "ecosystem", "packages", slug);
const publisher = "https://publication.example";

async function installPackage(env, slug) {
  const directory = join(packageDir(slug), "dist");
  const receipt = JSON.parse(await readFile(join(directory, "release.json"), "utf8"));
  const archive = join(directory, receipt.artifact);
  const result = await execFile("bash", ["scripts/cms-extensions.sh", "plugin:install-zip", archive], {
    cwd: repository, env: { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: receipt.sha256 },
  });
  const installed = JSON.parse(result.stdout).data;
  assert.equal(installed.manifest.key, slug.replaceAll("-", "_"));
  assert.equal(installed.package.sha256, receipt.sha256);
  assert.equal(installed.extension.status, "inactive");
  return installed.extension.id;
}

test("marketing archives register in parallel and the packages run against real CMS data", { timeout: 35000 }, async t => {
  const { base, request, env } = await fixtureCms(t, {
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_ANALYTICS_BEARER: bearer,
  });
  const slugs = ["seo-toolkit", "schema-builder", "analytics", "campaign-manager"];
  const installed = await Promise.all(slugs.map(slug => installPackage(env, slug)));
  assert.equal(new Set(installed).size, installed.length);
  assert.deepEqual(Object.keys((await request("/v1/extensions/manage")).counts).sort(), ["plugins","themes"]);

  for (const status of ["published","draft"]) {
    await request("/v1/entries", { payload: {
      content_type_key: "page", slug: status === "published" ? "open-house" : "private-plan",
      title: "Workshop open house", excerpt: "The spring event", body: "See [details](/page/open-house).", status,
      meta: { structured_data: { type: "Article", fields: {
        headline: "Workshop open house", datePublished: "2026-04-30",
        author: { name: "Demo Editor" }, mainEntityOfPage: "/page/open-house",
      } } },
    } });
  }
  const report = await auditSite({ cmsOrigin: base, siteOrigin: publisher });
  assert.ok(report.pages.some(row => row.path === "/page/open-house"));
  assert.ok(!report.pages.some(row => row.path === "/page/private-plan"));
  const delivered = await fetch(base + "/v1/entries/by-slug/page/open-house").then(response => response.json());
  const script = jsonLdScript(JSON.parse(delivered.data.meta_json).structured_data, publisher);
  assert.match(script, /"@type":"Article"/u);
  assert.match(script, /https:\/\/publication\.example\/page\/open-house/u);

  await request("/v1/content-types", { payload: { type_key: "campaign", label: "Campaign", singular_label: "Campaign" } });
  const args = [join(packageDir("campaign-manager"), "src", "cli.mjs"), "save", join(packageDir("campaign-manager"), "examples", "spring.json"), base];
  const first = JSON.parse((await execFile(process.execPath, args, { env: { ...process.env, ...env } })).stdout);
  const second = JSON.parse((await execFile(process.execPath, args, { env: { ...process.env, ...env } })).stdout);
  assert.equal(first.state, "created");
  assert.deepEqual(second, { id: first.id, state: "unchanged" });
  assert.equal((await fetch(base + "/v1/entries/by-slug/campaign/spring-open-house")).status, 404);

  const server = analyticsServer({
    databasePath: ":memory:", siteOrigin: publisher, adminBearer: bearer,
    allowedPaths: ["/page/open-house"], allowedEvents: ["page_view", "rsvp_complete"],
    allowedCampaigns: [campaign.key],
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const connector = `http://127.0.0.1:${server.address().port}`;
  for (const event of ["page_view", "rsvp_complete"]) {
    const recorded = await fetch(connector + "/v1/events", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: publisher },
      body: JSON.stringify({ event, path: campaign.landing, campaign: campaign.key }),
    });
    assert.equal(recorded.status, 204);
  }
  const plugins = await request("/v1/plugins");
  const analytics = plugins.items.find(row => row.plugin_key === "analytics");
  const config = JSON.parse(analytics.config_json);
  const activated = await fetch(base + "/v1/plugins/" + analytics.id, {
    method: "PATCH", headers: { Authorization: `Bearer ${env.CMS_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ config: { ...config, settings: { service_url: connector } }, status: "active" }),
  });
  await activated.body?.cancel();
  assert.equal(activated.status, 200);
  const invoked = await fetch(base + "/v1/abilities/plugin-analytics/analytics-report/run", {
    method: "POST", headers: { Authorization: `Bearer ${env.CMS_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ input: {} }),
  });
  const ability = await invoked.json();
  assert.equal(invoked.status, 200, JSON.stringify(ability.error));
  const counts = campaignReport(campaign, ability.data.result);
  assert.equal(counts.landings, 1);
  assert.equal(counts.conversions, 1);
});
