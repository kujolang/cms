import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { fixtureCms, listen, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

export async function startPublishedTheme(t, key, settings) {
  const { base, env, request } = await fixtureCms(t);
  const folder = key + "-theme";
  const release = JSON.parse(await readFile(join(repository, "ecosystem/evidence", folder + ".json")));
  const archive = await readFile(join(repository, "ecosystem/packages", folder, "dist", release.artifact));
  const upload = await fetch(base + "/v1/extensions/packages/upload", {
    method: "POST", headers: { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ expected_sha256: release.sha256, expected_kind: "theme", data_base64: archive.toString("base64") }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await upload.json();
  assert.equal(upload.status, 200, JSON.stringify(result.error));
  const installed = result.data;
  assert.equal(installed.manifest.key, key);
  assert.equal(installed.extension.status, "inactive");
  assert.equal(installed.package.sha256, release.sha256);

  const directory = installed.storage.install_root;
  await exec(process.execPath, [key === "journal" ? "scripts/seed.mjs" : "seed.mjs", "--apply"], { cwd: directory, env: { ...process.env, ...env } });
  await request("/v1/themes/" + installed.extension.id + "/activate", { payload: {} });
  if (settings) {
    await patch(base, env, "/v1/themes/" + installed.extension.id, { config: {
      package_manifest: installed.manifest, storage: installed.storage, package: installed.package,
      settings: { ...installed.manifest.defaults, ...settings },
    } });
  }
  const root = pathToFileURL(directory + "/");
  if (key === "journal") {
    const { createJournal } = await import(new URL("server.mjs", root));
    return { request, site: await listen(t, createJournal({ cmsOrigin: base })) };
  }
  const [{ createThemeServer }, { theme }] = await Promise.all([
    import(new URL("_theme-kit/server.mjs", root)), import(new URL("app/theme.mjs", root)),
  ]);
  const site = await listen(t, createThemeServer({ root, theme, cmsOrigin: base, siteOrigin: "https://documentation.example" }));
  return {
    site, request,
    async page(path, status = 200) {
      const url = site + path;
      let response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (status === 200 && response.status === 503) {
        await response.body?.cancel();
        await delay(150);
        response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      }
      assert.equal(response.status, status, path);
      return response.text();
    },
  };
}

