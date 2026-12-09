import assert from "node:assert/strict";
import { execFile as launch } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { fixtureCms, repository } from "../blueprints/fixture.mjs";

const execFile = promisify(launch);

test("Directories ZIP, typed drafts and public taxonomy filtering work against CMS", { timeout: 25000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t);
  const packageDir = join(repository, "ecosystem", "packages", "directories");
  const record = JSON.parse(await readFile(join(packageDir, "dist", "release.json"), "utf8"));
  const shell = { ...process.env, ...env, CMS_EXTENSION_EXPECTED_SHA256: record.sha256 };
  const output = await execFile("bash", ["scripts/cms-extensions.sh", "plugin:install-zip", join(packageDir, "dist", record.artifact)], {
    env: shell, cwd: repository,
  });
  assert.equal(JSON.parse(output.stdout).data.package.sha256, record.sha256);
  const config = join(packageDir, "examples/properties.json");
  const runner = join(packageDir, "src/cli.mjs");
  async function call(command, file) {
    const args = [runner, command, base, config, ...(file ? [file] : [])];
    const response = await execFile(process.execPath, args, { env: shell });
    return JSON.parse(response.stdout);
  }
  await call("model");
  const category = (await request("/v1/taxonomies")).items.find(row => row.taxonomy_key === "category");
  const term = await request(`/v1/taxonomies/${category.id}/terms`, {
    payload: { slug: "corner-lot", name: "Corner lot" }, replay: "directory-fixture-term",
  });
  const data = join(scratch, "directory-form.json");
  await writeFile(data, JSON.stringify({ title: "Corner brick walkup", slug: "corner-brick-walkup", description: "Near the market.",
    fields: { bedrooms: 2, location: "Halcyon" }, term_ids: [term.id] }));
  const draft = await call("submit", data);
  assert.equal(draft.status, "draft");
  assert.equal((await call("submit", data)).id, draft.id);
  assert.deepEqual((await call("search")).items, []);
  const published = await fetch(base + "/v1/entries/" + draft.id, {
    method: "PATCH", headers: { Authorization: `Bearer ${env.CMS_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "published" }),
  });
  assert.equal(published.status, 200, await published.text());
  const query = join(scratch, "directory-query.json");
  await writeFile(query, JSON.stringify({ query: "halcyon", term: term.id, field: "bedrooms", value: 2 }));
  const exact = await call("search", query);
  assert.equal(exact.items.length, 1);
  assert.equal(exact.items[0].slug, draft.slug);
});
