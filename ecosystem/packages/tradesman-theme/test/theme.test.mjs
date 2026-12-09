import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Tradesman serves services, service areas, projects, reviews, quotes and booking links", async (t) => {
  const fixture = await themeFixture(t, { theme, root, settings: { booking_url: "https://booking.example/residential" } });
  for (const [path, pattern] of [
    ["/", /Request a quote[\s\S]*Book a visit[\s\S]*Urgent service inquiries[\s\S]*Recent work/],
    ["/services", /Leak diagnosis/], ["/service-areas", /East Headland/], ["/testimonials", /work before they started/],
    ["/project/utility-room-refresh", /Project photographs[\s\S]*Talk to our team/],
    ["/service/fixture-installation", /https:\/\/booking.example\/residential/],
    ["/page/request-a-quote", /does not collect contact information/],
  ]) {
    const response = await fetch(fixture.url + path, { headers: { Authorization: "Bearer ignored" } });
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), pattern);
  }
  assert.equal(fixture.sawCredentials(), false);
});

test("Tradesman omits malformed contact configuration and denies private or unknown paths", async (t) => {
  const { url } = await themeFixture(t, { theme, root, settings: { service_phone: "123abc", quote_url: "javascript:alert(1)" } });
  assert.doesNotMatch(await (await fetch(url)).text(), /javascript|tel:/);
  assert.equal((await fetch(`${url}/service/missing`)).status, 404);
  assert.equal((await fetch(`${url}/v1/users`)).status, 404);
  assert.equal((await fetch(`${url}/projects`, { method: "POST" })).status, 405);
});
