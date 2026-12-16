// Exercise each reviewed package against disposable services, including optional
// integrations that otherwise skip when a sibling checkout isn't configured.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureCms } from "../blueprints/fixture.mjs";
const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
const packages = join(root, "ecosystem/packages");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const plugins = (
  await json(join(root, "ecosystem/mission.json"))
).missions.filter((m) => m.kind === "plugin");
assert.equal(new Set(plugins.map((p) => p.id)).size, 50);
const chrome = process.env.CHROME_BIN;
const env = {
  ...process.env,
  CMS_REPO: root,
  NO_COLOR: "1",
  POPUP_CHROMIUM: chrome,
  ACCESSIBILITY_CHROMIUM: chrome,
  CMS_PAGE_BUILDER_CHROMIUM: chrome,
  CAMPAIGN_ANALYTICS_PACKAGE: join(packages, "analytics"),
  AUTOMATION_PACKAGE: join(packages, "automation"),
  COMMERCE_SOURCE: join(packages, "commerce/src/server.mjs"),
  MEMBERSHIPS_SOURCE: join(packages, "memberships/src/server.mjs"),
  PAYMENTS_SOURCE: join(packages, "payments/src/server.mjs"),
  DISPATCH_REPO: process.env.DISPATCH_REPO || resolve(root, "../dispatch"),
  CMS_PUBLISHING_FACTORY_FIXTURE:
    process.env.CMS_PUBLISHING_FACTORY_FIXTURE ||
    resolve(root, "../publishing-house-factory"),
};
const selected = new Set(process.argv.slice(2));
for (const id of selected)
  assert.ok(
    plugins.some((p) => p.id === id),
    "Unknown plugin " + id,
  );
delete env.NODE_TEST_CONTEXT;
async function check(cwd, args, overrides = {}, binary = process.execPath) {
  const { stdout } = await run(binary, args, {
    cwd,
    env: { ...env, ...overrides },
    timeout: 150000,
    maxBuffer: 4194304,
  }).catch((error) => {
    throw new Error(
      [error.message, error.stdout, error.stderr].join("\n").slice(-3500),
    );
  });
  assert.doesNotMatch(
    stdout,
    /(?:ℹ skipped [1-9]|# SKIP|﹣ )/u,
    "A workflow was skipped. Check the optional fixtures.",
  );
}
for (const plugin of plugins) {
  if (selected.size && !selected.has(plugin.id)) continue;
  const name = plugin.artifacts[0].split("/")[1];
  assert.match(name, /^[a-z0-9-]+$/);
  const cwd = join(packages, name);
  const { scripts } = await json(join(cwd, "package.json"));
  test(plugin.id + " " + plugin.name, async (t) => {
    assert.ok(scripts.test);
    for (const key of Object.keys(scripts).filter((k) =>
      /^test(:|$)/.test(k),
    )) {
      await t.test(key, async (ctx) => {
        if (key === "test:browser")
          assert.ok(chrome, "Set CHROME_BIN to Chromium");
        const fixture =
          name === "content-blocks" && key === "test:cms"
            ? await fixtureCms(ctx)
            : null;
        await check(cwd, ["run", "--silent", key], fixture?.env, "npm");
      });
    }
  });
}
if (!selected.size) {
  for (const suite of "events-payments forms-newsletter ai-editorial commerce donation-invoices paid-membership online-course clothing-store home-services nonprofit online-magazine real-estate software-company independent-musician marketing-packages agent-publication security-center affiliates comments performance localization-editorial localization-seo page-builder page-builder-browser seo-discovery popup content-migrations content-models content-importer activity extension-settings publishing-house taxes portfolio-access studio-settings".split(
    " ",
  )) {
    test("integration " + suite, async () =>
      check(root, [
        "--test",
        join(import.meta.dirname, "verify-" + suite + ".test.mjs"),
      ]),
    );
  }
}
