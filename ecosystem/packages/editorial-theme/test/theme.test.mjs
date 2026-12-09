import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Editorial presents cover stories, issues, contributor profiles and category archives", async (t) => {
  const fixture = await themeFixture(t, { theme, root, settings: { site_title: "Independent Magazine", current_issue: "the-public-life" } });
  const checks = [
    ["/", /Independent Magazine[\s\S]*A Building for Everyone[\s\S]*Contributors/],
    ["/issues", /Volume 01[\s\S]*The Public Life/],
    ["/issue/the-public-life", /In this issue[\s\S]*The Hours We Give Away/],
    ["/author/nia-rowan", /Nia Rowan is the fictional design editor/],
    ["/category/editorial-architecture", /Architecture[\s\S]*A Building for Everyone/],
    ["/archive?q=third+place", /Third Place After Dark/],
    ["/article/a-building-for-everyone", /application\/ld\+json[\s\S]*class="prose"/],
  ];
  for (const [path, pattern] of checks) {
    const response = await fetch(fixture.url + path, { headers: { Authorization: "Bearer fixture" } });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, pattern);
    assert.doesNotMatch(html, /Unpublished fixture/);
  }
  assert.equal(fixture.sawCredentials(), false);
});

test("Editorial rejects draft and admin routes and reports upstream outage", async (t) => {
  const { url } = await themeFixture(t, { theme, root });
  assert.equal((await fetch(url + "/article/secret")).status, 404);
  assert.equal((await fetch(url + "/v1/users")).status, 404);
  assert.equal((await fetch(url + "/article/secret", { method: "POST" })).status, 405);
  const failed = await themeFixture(t, { theme, root, failed: true });
  const response = await fetch(failed.url);
  assert.equal(response.status, 503);
  assert.match(await response.text(), /temporarily unavailable/);
});

test("Editorial serves bounded CMS-managed raster media and HEAD without forwarding credentials", async (t) => {
  const { pngKey, unsafeKey, oversizedKey, bytes } = await import(new URL("testing.mjs", kitPath));
  const { url, mediaReads, sawCredentials } = await themeFixture(t, { theme, root });
  const response = await fetch(`${url}/media/${pngKey}`, { headers: { Cookie: "ignored=1", Authorization: "Bearer ignored" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert(Buffer.from(await response.arrayBuffer()).equals(bytes));
  const probe = await fetch(`${url}/media/${pngKey}`, { method: "HEAD" });
  assert.equal(probe.headers.get("content-length"), String(bytes.length));
  assert.equal((await probe.text()).length, 0);
  assert.equal((await fetch(`${url}/media/${unsafeKey}`)).status, 502);
  assert.equal((await fetch(`${url}/media/${oversizedKey}`)).status, 502);
  assert.equal((await fetch(`${url}/media/not-an-object.svg`)).status, 404);
  assert.equal(mediaReads(), 4);
  assert.equal(sawCredentials(), false);
});

test("Editorial links to a configured newsletter without accepting active URI schemes", async (t) => {
  const configured = await themeFixture(t, { theme, root, settings: { newsletter_url: "/newsletter/subscribe" } });
  const html = await (await fetch(configured.url)).text();
  assert.equal((html.match(/href="\/newsletter\/subscribe">Subscribe</g) || []).length, 1);
  const unsafe = await themeFixture(t, { theme, root, settings: { newsletter_url: "javascript:alert(1)" } });
  assert.doesNotMatch(await (await fetch(unsafe.url)).text(), /javascript:alert|>Subscribe</);
});
