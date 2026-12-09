import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { fixtureCms, listen, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

async function startPublishedTheme(t, key, settings) {
  const { base, env, request } = await fixtureCms(t);
  const folder = key + "-theme";
  const release = JSON.parse(await readFile(join(repository, "ecosystem/evidence", folder + ".json")));
  const archive = await readFile(join(repository, "ecosystem/packages", folder, "dist", release.artifact));
  const upload = await fetch(base + "/v1/extensions/packages/upload", {
    method: "POST", headers: { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ expected_sha256: release.sha256, expected_kind: "theme", data_base64: archive.toString("base64") }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await upload.json();
  assert.equal(upload.status, 200, JSON.stringify(result.error));
  const installed = result.data;
  assert.equal(installed.manifest.key, key);
  assert.equal(installed.extension.status, "inactive");
  assert.equal(installed.package.sha256, release.sha256);

  const directory = installed.storage.install_root;
  await exec(process.execPath, ["seed.mjs", "--apply"], { cwd: directory, env: { ...process.env, ...env } });
  await request("/v1/themes/" + installed.extension.id + "/activate", { payload: {} });
  if (settings) {
    await patch(base, env, "/v1/themes/" + installed.extension.id, { config: {
      package_manifest: installed.manifest, storage: installed.storage, package: installed.package,
      settings: { ...installed.manifest.defaults, ...settings },
    } });
  }
  const root = pathToFileURL(directory + "/");
  const [{ createThemeServer }, { theme }] = await Promise.all([
    import(new URL("_theme-kit/server.mjs", root)), import(new URL("app/theme.mjs", root)),
  ]);
  const site = await listen(t, createThemeServer({ root, theme, cmsOrigin: base, siteOrigin: "https://documentation.example" }));
  return {
    request,
    async page(path, status = 200) {
      const url = site + path;
      let response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (status === 200 && response.status === 503) {
        await response.body?.cancel();
        await delay(150);
        response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      }
      assert.equal(response.status, status, path);
      return response.text();
    },
  };
}

test("Index serves actual versioned CMS guides, heading links, related guides and author code", { timeout: 25000 }, async t => {
  const { page, request } = await startPublishedTheme(t, "index");
  const home = await page("/");
  assert.match(home, /Keel documentation/);
  const current = await page("/docs");
  assert.match(current, /Documentation · 1\.0/);
  assert.match(current, /getting-started-v1"[\s\S]*?<ul><li><a href="\/document\/organizing-content-v1"/);
  const legacy = await page("/docs?version=0.9");
  assert.match(legacy, /getting-started-v0/);
  assert.doesNotMatch(legacy, /organizing-content-v1/);
  const results = await page("/docs?version=1.0&q=export");
  const resultsSection = results.slice(results.indexOf("<h2>Documentation"));
  assert.match(resultsSection, /exporting-content-v1/);
  assert.doesNotMatch(resultsSection, /getting-started-v1/);
  const guide = await page("/document/getting-started-v1");
  assert.match(guide, /href="#section-1"[\s\S]*?id="section-1"/);
  assert.match(guide, /<code>mkdir -p keel-demo\/posts/);
  assert.match(guide, /Related guides[\s\S]*?organizing-content-v1/);
  await request("/v1/entries", { payload: {
    content_type_key: "document", title: "Private upgrade plan", slug: "private-upgrade-plan",
    status: "draft", body: "Private upgrade plans", meta: { version: "1.0" },
  } });
  await page("/document/private-upgrade-plan", 404);
  assert.doesNotMatch(await page("/docs?q=private"), /private-upgrade-plan/);
});

test("Studio exposes project narrative, gallery, experience, services, testimonial and contact from CMS", { timeout: 25000 }, async t => {
  const { page } = await startPublishedTheme(t, "studio");
  assert.match(await page("/"), /Notes on design, reading and making/);
  assert.match(await page("/work"), /Print Room Notes/);
  const project = await page("/project/print-room-notes");
  assert.match(project, /Project images[\s\S]*?Edition on the worktop/);
  assert.match(project, /alt="Opened handmade publication with nearby prints"/);
  assert.match(await page("/services"), /Publication design/);
  assert.match(await page("/experience"), /2021–present/);
  assert.match(await page("/testimonials"), /Avery \(fictional\)/);
  assert.match(await page("/page/studio-contact"), /href="mailto:tess@example\.com"/);
});

const directories = [
  ["byline", [
    ["/", /href="\/newsletter\/subscribe">Newsletter/],
    ["/books", /A Map of Low Water/],
    ["/book/a-map-of-low-water", /Excerpt[\s\S]*?Reviews[\s\S]*?Willow Book Review/],
    ["/page/biography", /About Iris Naylor/],
    ["/speaking", /A reading at the library/],
  ], { newsletter_url: "/newsletter/subscribe" }],
  ["signal", [
    ["/", /Going the long way/],
    ["/issues", /Where we keep the lists/],
    ["/issue/going-the-long-way", /I crossed the bridge before the wind came up/],
    ["/issue/the-subscriber-notes", /noindex,follow[\s\S]*?Continue in the subscriber edition[\s\S]*?href="\/member-account"/],
  ], { newsletter_url: "/newsletter/subscribe", member_url: "/member-account" }],
  ["frequency", [
    ["/shows", /The Low Room/],
    ["/show/the-low-room", /Room tone/],
    ["/episode/room-tone", /<audio controls[\s\S]*?\/audio\/room-tone\.mp3[\s\S]*?Transcript/],
    ["/hosts", /Mina Fox/],
  ]],
  ["foundation", [
    ["/services", /Chair and table repair/],
    ["/team", /Celia Ellis/],
    ["/locations", /Northbank workshop/],
    ["/faq", /Can you collect larger furniture/],
    ["/page/foundation-contact", /Contact Ashline Works/],
  ]],
  ["practice", [
    ["/providers", /Ren Liu/],
    ["/services", /Office visits/],
    ["/locations", /Alder Grove office/],
    ["/patient-resources", /Arriving for a visit/],
    ["/page/practice-appointments", /Appointments/],
  ]],
  ["market", [
    ["/vendors", /Juniper Orchard/],
    ["/vendor/juniper-orchard", /Orchard apple box/],
    ["/listings?q=orchard", /Orchard apple box/],
    ["/product_listing/orchard-apple-box", /Ask about this listing/],
  ]],
  ["editorial", [
    ["/", /The Hours We Give Away/],
    ["/issues", /The Public Life/],
    ["/issue/the-public-life", /A Building for Everyone/],
    ["/article/a-building-for-everyone", /Nia Rowan/],
    ["/page/author-nia-rowan", /fictional design editor/],
  ]],
  ["tradesman", [
    ["/services", /Leak diagnosis/],
    ["/service-areas", /East Headland/],
    ["/project/utility-room-refresh", /Project photographs/],
    ["/page/request-a-quote", /href="tel:/],
    ["/testimonials", /The team explained the work[\s\S]*?Jo, Northbank/],
  ]],
  ["launchpad", [
    ["/features", /Release timeline/],
    ["/integrations", /Git repositories/],
    ["/use-cases", /Platform teams/],
    ["/pricing", /Organization/],
    ["/changelog", /Release evidence in one view/],
    ["/faq", /Do I need an account/],
    ["/", /href="\/page\/request-a-walkthrough"/],
  ]],
  ["archive", [
    ["/collections", /href="\/photo_collection\/water-marks"/],
    ["/photo_collection/water-marks", /href="\/photograph\/ebb"/],
    ["/photograph/driftline", /Driftline/],
    ["/project/dark-beach-notes", /Notes from a dark beach/],
  ]],
  ["agency", [
    ["/work", /A clearer route through the museum/],
    ["/case_study/museum-wayfinding", /Brief[\s\S]*?Approach[\s\S]*?Outcomes/],
    ["/services", /Identity systems/],
    ["/team", /Ari Lowe/],
    ["/page/agency-contact", /mailto:/],
  ]],
  ["blueprint", [
    ["/collections", /Public interiors/],
    ["/project_collection/public-interiors", /Projects in this collection[\s\S]*?Courtyard reading room/],
    ["/project/courtyard-reading-room", /Built area[\s\S]*?Project gallery[\s\S]*?href="\/page\/blueprint-contact"/],
    ["/page/blueprint-contact", /Discuss a project/],
  ]],
  ["counsel", [
    ["/practice-areas", /Organization support/],
    ["/practice_area/organization-support", /Related attorneys[\s\S]*?Avery Pine/],
    ["/attorneys", /Riley Mercer/],
    ["/resources", /Preparing for a first meeting/],
    ["/page/counsel-contact", /Request a consultation/],
    ["/", /fictional firm and provides general publishing examples/],
  ]],
  ["ledger", [
    ["/services", /Business records review/],
    ["/service/business-records", /Advisors who offer this service[\s\S]*?Alyssa Holt/],
    ["/advisors", /Alyssa Holt/],
    ["/resources", /Preparing to share records/],
    ["/faq", /How does a consultation start/],
    ["/page/ledger-contact", /Contact the advisory team/],
  ]],
];

for (const [theme, publishedRoutes, settings] of directories) {
  test(theme + " renders its complete industry navigation against native CMS", { timeout: 30_000 }, async t => {
    const { page } = await startPublishedTheme(t, theme, settings);
    for (const [path, content] of publishedRoutes) assert.match(await page(path), content, path);
  });
}
