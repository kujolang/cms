import { test } from "node:test";
import { readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { startPublishedTheme } from "./published-theme.mjs";

const chromium = process.env.CMS_PAGE_BUILDER_CHROMIUM;
const run = promisify(execFile);
const script = fileURLToPath(new URL("theme-journey.py", import.meta.url));
for (const folder of (await readdir(new URL("../packages/", import.meta.url))).filter(name => name.endsWith("-theme")).sort()) {
  const key = folder.slice(0, -6);
  test(key + " public keyboard journey", { skip: !chromium, timeout: 50000 }, async t => {
    const { site } = await startPublishedTheme(t, key);
    const { stdout } = await run("python3", [script, chromium, site, key], { timeout: 30000 });
    if (stdout.trim()) t.diagnostic(stdout.trim());
  });
}
