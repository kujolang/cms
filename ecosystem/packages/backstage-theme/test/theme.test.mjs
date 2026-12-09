import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root = new URL("../", import.meta.url);

test("Backstage presents artists, music playback, tour details, merch and press", async (t) => {
  const { url, sawCredentials } = await themeFixture(t, { theme, root });
  for (const [route, pattern] of [
    ["/", /Hear the releases[\s\S]*Live shows[\s\S]*Releases/],
    ["/music", /Dark Water Sessions/],
    ["/album/dark-water-sessions", /Harbor Lights[\s\S]*audio controls[\s\S]*Blue Room/],
    ["/artist/mothline-ensemble", /Discography[\s\S]*Dark Water Sessions/],
    ["/tour", /Signal House listening room/], ["/merch", /Milepost liner notes/],
    ["/page/press-kit", /Press kit/],
  ]) {
    const response = await fetch(url + route, { headers: { Authorization: "Bearer ignored" } });
    assert.equal(response.status,200,route);
    assert.match(await response.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
});

test("Unknown and protected routes fail closed", async (t) => {
  const { url } = await themeFixture(t, { theme, root });
  assert.equal((await fetch(url + "/album/missing")).status,404);
  assert.equal((await fetch(url + "/v1/entries")).status,404);
  assert.equal((await fetch(url + "/tour",{ method:"POST" })).status,405);
});

test("A directly opened show has a visible schedule and venue", async (t) => {
  const { url } = await themeFixture(t, { theme, root });
  const response = await fetch(url + "/event/signal-house-session");
  assert.equal(response.status, 200);
  assert.match(await response.text(),
    /<time datetime="2027-02-26T19:30:00\.000Z">Feb 26, 2027<\/time> · Signal House · Northbank/u);
});
