import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixtureCms, install, listen, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

test("SEO Toolkit audits published menu and sitemap coverage without probing private routes", { timeout: 25000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const installed = await install(env, "seo_toolkit", "seo-toolkit", "plugin");
  const pin = JSON.parse(await readFile(join(repository, "ecosystem/evidence/seo-toolkit.json")));
  assert.equal(installed.package.sha256, pin.sha256);

  for (const [slug, status, body] of [
    ["building-workshops", "published", "Our working workshop schedule."],
    ["handmade-classes", "published", "See [retired guides](/guides/old-handbook)."],
    ["draft-plans", "draft", "Private draft."],
  ]) {
    await request("/v1/entries", { payload: { content_type_key: "page", title: slug, slug, status, body } });
  }
  const { items: menus } = await request("/v1/menus");
  const header = menus.find(menu => menu.location === "header");
  assert.ok(header);
  for (const [label, url] of [
    ["Workshops", "/page/building-workshops"], ["Retired events", "/events/old-season"],
    ["Public landing page", "/workshops/"], ["Administration", "/cms/plugins"], ["Private download", "/lang/fr/downloads/certificates"],
    ["Outside publication", "https://unrelated.example.test/outside"],
  ]) {
    await request("/v1/menus/" + header.id + "/items", { payload: { label, url } });
  }
  const requests = [];
  let site;
  const service = createServer((incoming, outgoing) => {
    requests.push([incoming.method, incoming.url, incoming.headers.authorization]);
    if (incoming.url === "/sitemap.xml") {
      return outgoing.writeHead(200, { "content-type": "application/xml" }).end(
        `<sitemapindex><sitemap><loc>${site}/maps/sitemap-pages.xml</loc></sitemap><sitemap><loc>https://unrelated.example.test/sitemap.xml</loc></sitemap></sitemapindex>`,
      );
    }
    if (incoming.url === "/maps/sitemap-pages.xml") {
      return outgoing.writeHead(200, { "content-type": "application/xml" }).end(
        `<map:urlset xmlns:map="http://www.sitemaps.org/schemas/sitemap/0.9"><map:url><map:loc >${site}/page/building-workshops</map:loc></map:url><!-- <loc>${site}/page/handmade-classes</loc> --><map:url><map:loc>${site}/cms/plugins</map:loc></map:url></map:urlset>`,
      );
    }
    outgoing.writeHead(incoming.url === "/workshops/" ? 200 : 410).end();
  });
  site = await listen(t, service);
  const cli = join(installed.storage.install_root, "src", "cli.mjs");
  const { stdout } = await exec(process.execPath, [cli, "audit", base, site, "--discovery", "--probe"]);
  const report = JSON.parse(stdout);
  assert.ok(report.audited >= 2);
  assert.ok(report.pages.every(page => page.path !== "/page/draft-plans"));
  const linked = report.pages.find(page => page.path === "/page/building-workshops");
  const unlisted = report.pages.find(page => page.path === "/page/handmade-classes");
  assert.ok(!linked.recommendations.some(issue => issue.code === "orphan"));
  assert.ok(unlisted.recommendations.some(issue => issue.code === "orphan"));
  assert.deepEqual(unlisted.broken_links, ["/guides/old-handbook"]);
  assert.deepEqual(report.discovery.navigation.broken_links, ["/events/old-season"]);
  assert.deepEqual(report.discovery.navigation.unchecked_links, []);
  const { missing_audited_paths, ...sitemap } = report.discovery.sitemap;
  assert.deepEqual(sitemap, { available: true, documents: 2, paths_found: 1, truncated: false });
  assert.ok(missing_audited_paths.includes("/page/handmade-classes"));
  assert.ok(!missing_audited_paths.includes("/page/building-workshops"));
  assert.deepEqual(requests.map(([method, path]) => method + " " + path).sort(), [
    "GET /maps/sitemap-pages.xml", "GET /sitemap.xml", "HEAD /events/old-season", "HEAD /guides/old-handbook", "HEAD /workshops/",
  ]);
  assert.ok(requests.every(([, , authorization]) => authorization === undefined));
});
