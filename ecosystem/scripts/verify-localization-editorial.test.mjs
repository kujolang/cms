import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";

async function unpack(key, folder, cms) {
  const installed = await install(cms.env, key, folder, "plugin");
  const dist = join(repository, "ecosystem", "packages", folder, "dist");
  const receipt = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
  const archive = join(dist, receipt.artifact);
  const zip = await readFile(archive);
  const sha256 = createHash("sha256").update(zip).digest("hex");
  assert.equal(receipt.sha256, sha256);
  assert.equal(installed.package.sha256, sha256);
  assert.equal(receipt.size_bytes, zip.length);
  const destination = join(cms.scratch, folder);
  await mkdir(destination);
  execFileSync("unzip", ["-q", archive, "-d", destination]);
  await patch(cms.base, cms.env, "/v1/plugins/" + installed.extension.id, { status: "active" });
  return { destination, id: installed.extension.id };
}

test("Exact Localization ZIP reports private native review state and preserves published discovery", { timeout: 60000 }, async t => {
  const cms = await fixtureCms(t);
  const [localization, editorial] = await Promise.all([
    unpack("localization", "localization", cms),
    unpack("editorial_workflow", "editorial-workflow", cms),
  ]);
  const [{ createLocalizationServer }, { createEditorialServer }] = await Promise.all([
    import(pathToFileURL(join(localization.destination, "src/server.mjs"))),
    import(pathToFileURL(join(editorial.destination, "src/server.mjs"))),
  ]);
  const serviceBearer = randomBytes(24).toString("hex");
  const editorialOrigin = await listen(t, createEditorialServer({
    cmsOrigin: cms.base, databasePath: join(cms.scratch, "workflow.sqlite"), serviceBearer,
  }));

  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const site = "http://127.0.0.1:" + port;
  const configuration = JSON.parse(await readFile(join(localization.destination, "examples/locales.json")));
  const connector = createLocalizationServer({ cmsOrigin: cms.base, siteOrigin: site, editorialOrigin,
    configuration, statusBearer: serviceBearer });
  await new Promise(resolve => connector.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => connector.close(resolve)));

  async function actor(username, role_key) {
    const user = await cms.request("/v1/users", { payload: { username, role_key, display_name: username,
      status: "active", email: username + "@example.test", password_hash: randomBytes(32).toString("hex"),
      password_salt: randomBytes(32).toString("hex") } });
    const { session } = await cms.request("/v1/auth/sessions", { payload: { user_id: user.id } });
    return { id: user.id, token: session.token };
  }
  const operator = await actor("localization-operator", "super_admin");
  const writer = await actor("localization-writer", "author");
  const reviewer = await actor("localization-reviewer", "editor");
  const otherEditor = await actor("localization-other-editor", "editor");
  const reader = await actor("localization-reader", "subscriber");
  async function entry(slug, locale, status) {
    return cms.request("/v1/entries", { payload: {
      content_type_key: "article", slug, title: slug, status, body: "Native localization fixture.",
      meta: { localization: { schema: "kujo.cms.localization/v1", group: "coast", locale } },
    } });
  }
  await entry("coast-english", "en", "published");
  const queued = await entry("coast-canadian-private", "fr-ca", "draft");
  const changed = await entry("coast-french-private", "fr", "draft");
  await entry("coast-german-archived", "de", "archived");
  const statusRoute = "/v1/editorial/groups/article/coast";

  async function inspect(path, token, status = 200, headers = {}) {
    const response = await fetch(site + path, { headers: { ...headers, ...(token && { authorization: "Bearer " + token }) } });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return data;
  }
  async function state(locale, expected, token = reviewer.token) {
    const result = await inspect(statusRoute, token);
    assert.deepEqual(Object.keys(result).sort(), ["group", "status", "type"]);
    assert.equal(result.group, "coast");
    assert.equal(result.type, "article");
    assert.deepEqual(result.status.find(item => item.locale === locale), { locale, state: expected });
    assert.doesNotMatch(JSON.stringify(result), /private|archived|fixture|cms_version|revision|assignment/u);
  }
  await inspect(statusRoute, undefined, 401);
  await inspect(statusRoute, serviceBearer, 401);
  await inspect(statusRoute, reader.token, 403);
  await inspect(statusRoute, writer.token, 403);
  await inspect(statusRoute, reviewer.token, 401, { origin: "https://outside.example.test" });
  await inspect("/v1/editorial/groups/article/unknown", reviewer.token, 404);
  await state("fr-ca", "draft");
  await state("de", "unavailable");
  await state("en", "published");

  async function workflow(path, who, body, status = 200) {
    const response = await fetch(editorialOrigin + path, {
      method: "POST", headers: { authorization: "Bearer " + who.token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  async function review(entry, locale) {
    const assignment = await workflow("/v1/workflows", operator, {
      entry_id: entry.id, assignee_id: writer.id, reviewer_id: reviewer.id,
    }, 201);
    const path = "/v1/workflows/" + entry.id + "/actions";
    const requested = await workflow(path, writer, { action: "request_review", expected_version: assignment.version });
    await state(locale, "in_review");
    await state(locale, "draft", otherEditor.token);
    const approved = await workflow(path, reviewer, { action: "approve", expected_version: requested.version });
    await state(locale, "approved");
    return { path, approved };
  }

  const stale = await review(changed, "fr");
  await patch(cms.base, cms.env, "/v1/entries/" + changed.id, { title: "Changed private draft" });
  const database = new DatabaseSync(join(cms.scratch, "cms.db"));
  try { database.prepare("UPDATE entries SET updated_at=? WHERE id=?").run(stale.approved.cms_version, changed.id); }
  finally { database.close(); }
  assert.equal(String((await cms.request("/v1/entries/" + changed.id)).updated_at), stale.approved.cms_version);
  await state("fr", "draft");
  await workflow(stale.path, reviewer, { action: "publish", expected_version: stale.approved.version }, 409);
  const approved = await review(queued, "fr-ca");
  const publicBefore = await inspect("/v1/groups/article/coast?locale=fr-ca", reviewer.token);
  assert.equal(publicBefore.fallback, true);
  assert.equal(publicBefore.resolved_locale, "en");
  assert.deepEqual(publicBefore.alternates.map(item => item.hreflang), ["en", "x-default"]);
  assert.equal(publicBefore.status.find(item => item.locale === "fr-ca").state, "unavailable");
  assert.doesNotMatch(JSON.stringify(publicBefore), /private|approved|review/u);
  await workflow(approved.path, reviewer, { action: "publish", expected_version: approved.approved.version });
  await state("fr-ca", "published");
  await state("fr", "draft");
  const publicAfter = await inspect("/v1/groups/article/coast?locale=fr-ca");
  assert.equal(publicAfter.fallback, false);
  assert.equal(publicAfter.resolved_locale, "fr-ca");
  assert.deepEqual(publicAfter.alternates.map(item => item.hreflang), ["en", "fr-CA", "x-default"]);
  assert.doesNotMatch(JSON.stringify(await inspect("/v1/seo/variants")), /coast-french-private|coast-german-archived/u);

  await patch(cms.base, cms.env, "/v1/plugins/" + editorial.id, { status: "inactive" });
  await state("fr", "draft");
  await state("fr-ca", "published");
  await patch(cms.base, cms.env, "/v1/plugins/" + localization.id, { status: "inactive" });
  await inspect(statusRoute, reviewer.token, 404);
});
