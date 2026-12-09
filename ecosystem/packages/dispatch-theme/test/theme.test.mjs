import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Dispatch renders breaking news, feature story, searchable archive and editorial sections", async (t) => {
  const fixture = await themeFixture(t, { theme, root, settings: { site_title: "Local Desk" } });
  const checks = [
    ["/", /Local Desk[\s\S]*Breaking[\s\S]*First commuter trains[\s\S]*Latest dispatches/],
    ["/sections", /News sections[\s\S]*Transit[\s\S]*Neighbourhoods/],
    ["/category/dispatch-city-hall", /City Hall[\s\S]*Council sets public hearing/],
    ["/archive?q=weekend+buses", /Weekend buses will turn at Birch Street/],
    ["/author/eva-calder", /Eva Calder is a fictional local reporter/],
    ["/article/dispatch-northbank-rail", /NewsArticle[\s\S]*Also in Transit/],
    ["/page/dispatch-about", /sample stories are illustrative/],
  ];
  for (const [path, pattern] of checks) {
    const response = await fetch(fixture.url + path, { headers: { Cookie: "ignored=1" } });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, pattern);
    assert.doesNotMatch(html, /Unpublished fixture/);
  }
  assert.equal(fixture.sawCredentials(), false);
});

test("Disabled breaking status, unpublished content, and upstream outages have safe states", async (t) => {
  const { url } = await themeFixture(t, { theme, root, settings: { show_breaking: false } });
  const home = await fetch(url);
  assert.equal(home.status, 200);
  assert.doesNotMatch(await home.text(), /class="breaking"/);
  assert.equal((await fetch(url + "/article/secret")).status, 404);
  assert.equal((await fetch(url + "/v1/users")).status, 404);
  assert.equal((await fetch(url + "/v1/webmcp/site", { method: "POST" })).status, 405);
  const failed = await themeFixture(t, { theme, root, failed: true });
  const response = await fetch(failed.url);
  assert.equal(response.status, 503);
  assert.match(await response.text(), /News feed unavailable/);
});
