// Run with a local playwright-core installation and its matching WebKit browser.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { startPublishedTheme } from "../ecosystem/scripts/published-theme.mjs";

const modulePath = process.env.CMS_PLAYWRIGHT_CORE;
const { webkit, devices } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : "playwright-core");
const root = new URL("../ecosystem/", import.meta.url);
const routes = new Map(Object.entries(JSON.parse(await readFile(new URL("scripts/theme-journeys.json", root), "utf8"))));
const themes = (await readdir(new URL("packages/", root))).filter(key => key.endsWith("-theme"));
assert.deepEqual([...routes.keys()].sort(), themes.map(folder => folder.slice(0, -6)).sort());

for (const [key, destination] of routes) {
  test(key + " WebKit touch journey", { timeout: 50000 }, async t => {
    const { site } = await startPublishedTheme(t, key);
    const browser = await webkit.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ ...devices["iPhone 13"], serviceWorkers: "block" });
    await page.route("**/*", route => route.request().url().startsWith(site + "/") ? route.continue() : route.abort());
    page.setDefaultTimeout(6000);
    assert.equal((await page.goto(site + "/")).status(), 200);
    for (const path of ["/", destination]) {
      const main = page.getByRole("main");
      await main.waitFor();
      assert.match(await main.ariaSnapshot(), /heading "/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, path);
      if (path === "/") {
        await main.locator('a[href="' + destination + '"]').first().tap();
        await page.waitForURL(site + destination);
      }
    }
    await page.goBack();
    assert.equal(page.url(), site + "/");
  });
}
