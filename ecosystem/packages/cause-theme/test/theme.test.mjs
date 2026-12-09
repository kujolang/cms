import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Cause renders public programs, volunteer links, fundraising progress, impact and events", async (t) => {
  const fixture = await themeFixture(t, { theme, root, settings: { donation_url: "https://donations.example/campaign" } });
  for (const [path, pattern] of [
    ["/", /Get involved[\s\S]*Our programs[\s\S]*Current campaign[\s\S]*Upcoming events/],
    ["/programs", /Open garden hours/], ["/impact", /What we grew together/], ["/events", /Spring open garden day/],
    ["/campaign/more-growing-beds", /\$7,250[\s\S]*\$18,000[\s\S]*https:\/\/donations.example\/campaign/],
    ["/event/spring-open-day", /Fictional East Shore Garden[\s\S]*Register/],
  ]) {
    const response = await fetch(fixture.url + path, { headers: { Cookie: "demo=ignored" } });
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), pattern);
  }
  assert.equal(fixture.sawCredentials(), false);
});

test("Cause never exposes malformed donation actions and falls back clearly", async (t) => {
  const { url } = await themeFixture(t, { theme, root, settings: { donation_url: "javascript:alert(1)" } });
  const response = await fetch(url + "/campaigns");
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /javascript|>Donate</);
  assert.equal((await fetch(url + "/campaign/missing")).status, 404);
  assert.equal((await fetch(url + "/v1/entries")).status, 404);
  assert.equal((await fetch(url + "/campaigns", { method: "POST" })).status, 405);
  const failed = await themeFixture(t, { theme, root, failed: true });
  assert.equal((await fetch(failed.url)).status, 503);
});
