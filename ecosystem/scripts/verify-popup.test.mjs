import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

test("Popup Builder serves exact installed assets and stops showing campaigns on deactivation", { timeout: 90000 }, async t => {
  const { base, env } = await fixtureCms(t);
  const release = JSON.parse(await readFile(join(repository, "ecosystem/evidence/popup-builder.json"), "utf8"));
  const installed = await install(env, "popup-builder", "popup-builder", "plugin");
  assert.equal(installed.package.sha256, release.sha256);
  const directory = installed.storage.install_root;
  const { createPopupServer } = await import(pathToFileURL(join(directory, "src/server.mjs")));
  const config = JSON.parse(await readFile(join(directory, "examples/promotions.json"), "utf8"));
  const service = await listen(t, await createPopupServer({ cmsOrigin: base, config }));
  async function promotions() {
    const response = await fetch(service + "/popup/v1/promotions", { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  assert.deepEqual(await promotions(), []);
  const plugin = "/v1/plugins/" + installed.extension.id;
  await patch(base, env, plugin, { status: "active" });
  assert.deepEqual((await promotions()).map(promotion => promotion.id), config.map(promotion => promotion.id));
  const module = await fetch(service + "/popup/client.mjs", { signal: AbortSignal.timeout(5000) });
  const sha = bytes => createHash("sha256").update(bytes).digest("hex");
  assert.equal(sha(Buffer.from(await module.arrayBuffer())), sha(await readFile(join(directory, "src/client.mjs"))));
  if (process.env.POPUP_RUN_BROWSER === "1") {
    const chrome = process.env.CMS_PAGE_BUILDER_CHROMIUM;
    await exec("python3", ["scripts/test-browser.py"], { cwd: directory, timeout: 70000,
      env: { ...process.env, POPUP_CMS_ORIGIN: base, POPUP_CMS_TEST_TOKEN: env.CMS_API_TOKEN,
        POPUP_CMS_TEST_PLUGIN: plugin, ...(chrome && { POPUP_CHROMIUM: chrome }) } });
  } else {
    await patch(base, env, plugin, { status: "inactive" });
  }
  assert.deepEqual(await promotions(), []);
});
