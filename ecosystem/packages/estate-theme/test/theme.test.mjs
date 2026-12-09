import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Estate renders real property, gallery, agent and inquiry content", async (t) => {
  const fixture = await themeFixture(t, { theme, root, settings: { inquiry_label: "Arrange a viewing" } });
  for (const [path, pattern] of [
    ["/", /Find your place by the water[\s\S]*Featured properties[\s\S]*Meet the agents/],
    ["/properties", /2 properties[\s\S]*28 Ridge View[\s\S]*14 Birch Lane/],
    ["/property/ridge-view-cottage", /\$695,000[\s\S]*Property gallery[\s\S]*Arrange a viewing[\s\S]*Marin Holt/],
    ["/agents", /Anika Desai/], ["/agent/marin-holt", /mailto:marin@example.com/],
    ["/page/headland-inquiries", /mailto:viewings@example.com/],
  ]) {
    const response = await fetch(fixture.url + path, { headers: { Authorization: "Bearer ignored" } });
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), pattern);
  }
  assert.equal(fixture.sawCredentials(), false);
});

test("Estate combines filters and returns safe empty and missing states", async (t) => {
  const { url } = await themeFixture(t, { theme, root });
  const result = await fetch(`${url}/properties?location=Northbank&type=Townhouse&beds=3&max_price=450000`);
  const rendered = await result.text();
  assert.equal(result.status, 200);
  assert.match(rendered, /1 property[\s\S]*14 Birch Lane/);
  assert.doesNotMatch(rendered, /28 Ridge View/);
  const empty = await fetch(`${url}/properties?max_price=100`);
  assert.match(await empty.text(), /No properties match/);
  assert.equal((await fetch(`${url}/article/secret`)).status, 404);
  assert.equal((await fetch(`${url}/v1/abilities`)).status, 404);
  assert.equal((await fetch(`${url}/properties`, { method: "POST" })).status, 405);
});
