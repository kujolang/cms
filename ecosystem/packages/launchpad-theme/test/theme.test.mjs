import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Launchpad renders the complete product site and configurable CTA", async (t) => {
  const fixture = await themeFixture(t, { theme, root, settings: { site_title: "Release Workspace", cta_label: "Talk to us", cta_url: "/page/request-a-walkthrough" } });
  for (const [path, pattern] of [
    ["/", /Release Workspace[\s\S]*See every service that ships[\s\S]*Product capabilities[\s\S]*Changelog/],
    ["/features", /Release timeline/], ["/pricing", /\$29 \/ month[\s\S]*Talk to us/],
    ["/integrations", /Signed event receiver/], ["/use-cases", /Platform teams/],
    ["/changelog", /Release evidence in one view/], ["/faq", /<summary>Does Harborline host source code/],
    ["/page/request-a-walkthrough", /Request a walkthrough/], ["/feature/ownership-map", /owning team/],
  ]) {
    const response = await fetch(fixture.url + path, { headers: { Cookie: "private=ignored" } });
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), pattern);
  }
  assert.equal(fixture.sawCredentials(), false);
});

test("Launchpad ignores unsafe links and excludes drafts", async (t) => {
  const { url } = await themeFixture(t, { theme, root, settings: { cta_url: "javascript:alert(1)" } });
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /javascript:alert|Unpublished fixture/);
  assert.equal((await fetch(`${url}/article/secret`)).status, 404);
  assert.equal((await fetch(`${url}/v1/users`)).status, 404);
  const failed = await themeFixture(t, { theme, root, failed: true });
  assert.equal((await fetch(failed.url)).status, 503);
});
