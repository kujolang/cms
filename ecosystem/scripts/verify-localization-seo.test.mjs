import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { fixtureCms, install, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

test("Localization and SEO Toolkit use pinned canonical routes and bounded public link probes", { timeout: 60000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const packages = join(repository, "ecosystem/packages");
  const [localization, seo] = await Promise.all([
    install(env, "localization", "localization", "plugin"),
    install(env, "seo_toolkit", "seo-toolkit", "plugin"),
  ]);
  const extracted = {};
  for (const folder of ["localization", "seo-toolkit"]) {
    const destination = extracted[folder] = join(scratch, folder);
    const dist = join(packages, folder, "dist");
    const { artifact } = JSON.parse(await readFile(join(dist, "release.json")));
    await mkdir(destination);
    await exec("unzip", ["-q", join(dist, artifact), "-d", destination]);
  }
  const { createLocalizationServer } = await import(pathToFileURL(join(extracted.localization, "src/server.mjs")));
  const configuration = JSON.parse(await readFile(join(extracted.localization, "examples/locales.json")));
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const site = "http://127.0.0.1:" + port;
  const server = createLocalizationServer({ cmsOrigin: base, siteOrigin: site, configuration,
    statusBearer: "localization-seo-test-only-bearer" });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const extension of [localization, seo]) {
    await patch(base, env, "/v1/plugins/" + extension.extension.id, { status: "active" });
  }

  async function entry(slug, { locale, status = "published", group = "coastal", noindex = false, body = "A coastal walk." } = {}) {
    return request("/v1/entries", { payload: {
      content_type_key: "article", slug, title: slug, status, body,
      meta: { ...(locale && { localization: { schema: "kujo.cms.localization/v1", group, locale } }),
        ...(noindex && { seo: { noindex: true } }) },
    } });
  }

  await entry("coast", { locale: "en", body: "[French](/lang/fr/article/cote) [Missing](/lang/fr/article/absent) " +
    "[Fallback](/lang/fr-ca/article/cote) [External](https://external.invalid/article/do-not-probe)" });
  const french = await entry("cote", { locale: "fr" });
  await entry("original");
  await entry("unpublished", { locale: "fr-ca", status: "draft" });
  await entry("hidden-index", { locale: "de", noindex: true });
  await entry("ambiguous-first", { locale: "fr", group: "ambiguous" });
  await entry("ambiguous-second", { locale: "fr", group: "ambiguous" });

  const html = await fetch(site + "/lang/fr/article/cote");
  assert.equal(html.status, 200);
  const markup = await html.text();
  assert.match(markup, /hreflang="en"[^>]+\/lang\/en\/article\/coast/u);
  assert.match(markup, /hreflang="x-default"/u);
  const head = await fetch(site + "/lang/fr/article/cote", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  async function audit() {
    const result = await exec(process.execPath, [join(extracted["seo-toolkit"], "src/cli.mjs"),
      "audit", base, site, "--localization", site, "--probe"]);
    return JSON.parse(result.stdout);
  }
  const report = await audit();
  const english = report.pages.find(item => item.path === "/lang/en/article/coast");
  assert.ok(english);
  assert.deepEqual(english.broken_links, ["/lang/fr/article/absent"]);
  assert.deepEqual(english.unchecked_links, ["/lang/fr-ca/article/cote"]);
  assert.equal(report.pages.some(item => item.path === "/lang/fr/article/cote"), true);
  assert.equal(report.pages.some(item => item.path === "/article/original"), true);
  assert.ok(!JSON.stringify(report).match(/unpublished|hidden-index|ambiguous-|external\.invalid/u));
  assert.ok(!report.pages.some(item => item.path === "/article/coast" || item.path === "/article/cote"));

  await patch(base, env, "/v1/entries/" + french.id, { status: "draft" });
  const withdrawn = await audit();
  assert.ok(!withdrawn.pages.some(item => item.path === "/lang/fr/article/cote"));
  assert.ok(!withdrawn.pages.some(item => item.path === "/article/cote"));
  await patch(base, env, "/v1/plugins/" + localization.extension.id, { status: "inactive" });
  await assert.rejects(audit, error => /Localization SEO projection returned HTTP 404/u.test(error.stderr));
});
