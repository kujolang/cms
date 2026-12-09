import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { applyBlueprint, planBlueprint } from "./installer.mjs";
import { loadBlueprint, validateBlueprint } from "./manifest.mjs";
import { fixtureCms } from "./fixture.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));

test("all ten independent manifests validate, including checked media files", async () => {
  const packages = (await readdir(directory, { withFileTypes: true })).filter(row => row.isDirectory());
  const validated = await Promise.all(packages.map(item => loadBlueprint(join(directory, item.name, "blueprint.json"))));
  assert.deepEqual(validated.map(item => item.value.id).sort(), Array.from({ length: 10 }, (_, index) => `B${String(index + 1).padStart(2, "0")}`));
});

test("manifest rejects unsafe paths, secrets, unknown relationships and invalid typed fields", async () => {
  const { value } = await loadBlueprint(join(directory, "real-estate-agency", "blueprint.json"));
  for (const change of [
    data => { data.media[0].file = "../fixture.webp"; },
    data => { data.plugins[0].config = { nested: { api_token: "synthetic" } }; },
    data => { data.entries[0].terms = ["category/fabricated"]; },
    data => { data.entries[1].meta.bedrooms = "two"; },
    data => { data.menus[0].items[0].url = "//example.test"; },
  ]) {
    const copy = structuredClone(value);
    change(copy);
    assert.throws(() => validateBlueprint(copy), /Invalid blueprint/);
  }
});


test("live CMS preflight blocks unavailable packages, imports safely and detects customer edits", { timeout: 35000 }, async t => {
  const { base, request, env } = await fixtureCms(t);
  const input = await loadBlueprint(join(directory, "clothing-store", "blueprint.json"));
  const blocked = await applyBlueprint(input, request, env);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.applied.length, 0);
  const lookup = "/v1/entries/by-slug/article/clothing-store-field-notes";
  const missing = { missing: true };
  assert.equal(await request(lookup, missing), null);

  const journal = await import("../packages/journal-theme/kujo-theme.json", { with: { type: "json" } });
  await request("/v1/themes/install", { payload: {
    manifest: journal.default, activate: true, settings: { ...journal.default.defaults, site_title: "Still Loom" },
  } });
  // This fixture isolates the importer. The clothing production dependencies
  // remain part of its manifest and are tested above as required gates.
  input.value.theme = { key: "journal", version: "1.0.0", settings: { site_title: "Still Loom" } };
  input.value.plugins = [];
  const preview = (await planBlueprint(input, request, env)).summary;
  assert.equal(preview.blocked, false, JSON.stringify(preview));
  assert.ok(preview.rows.filter(row => row.state === "create").length >= 8);
  assert.equal(await request(lookup, missing), null);

  const first = await applyBlueprint(input, request, env);
  assert.equal(first.blocked, false, JSON.stringify(first));
  assert.ok(first.applied.length >= 8);
  const delivered = await fetch(base + lookup);
  const { data: entry } = await delivered.json();
  assert.equal(delivered.status, 200);
  assert.match(JSON.parse(entry.meta_json).cover_image, /^\/media\//u);
  assert.equal(JSON.parse(entry.meta_json).blueprint, "B02");
  const second = await applyBlueprint(input, request, env);
  assert.deepEqual(second.applied, []);
  assert.equal(second.blocked, false, JSON.stringify(second));

  const source = input.value.entries.find(item => item.slug === "clothing-store-field-notes");
  source.title = "Customer-edited content";
  const conflicting = await applyBlueprint(input, request, env);
  assert.equal(conflicting.blocked, true);
  assert.ok(conflicting.rows.some(row => row.kind === "entry" && row.state === "conflict"));
  assert.equal((await request(lookup)).title, entry.title);
});

test("replayed menu items and taxonomy term creations retain the first receipt", { timeout: 30000 }, async t => {
  const { request } = await fixtureCms(t);
  const taxonomyBody = { taxonomy_key: "bp-replays", label: "Replay tags" };
  const taxonomy = await request("/v1/taxonomies", { payload: taxonomyBody, replay: "blueprint-replay-taxonomy" });
  const termRoute = `/v1/taxonomies/${taxonomy.id}/terms`;
  const body = { slug: "blueprint-tag", name: "Blueprint tag" };
  const first = await request(termRoute, { payload: body, replay: "blueprint-replay-term" });
  assert.equal((await request(termRoute, { payload: body, replay: "blueprint-replay-term" })).id, first.id);
  const menu = await request("/v1/menus", { payload: { menu_key: "bp-replays", name: "Blueprint footer", location: "footer" }, replay: "blueprint-replay-menu" });
  const menuRoute = `/v1/menus/${menu.id}/items`;
  const item = { label: "Orientation", url: "/page/orientation" };
  const menuItem = await request(menuRoute, { payload: item, replay: "blueprint-replay-menu-item" });
  assert.equal((await request(menuRoute, { payload: item, replay: "blueprint-replay-menu-item" })).id, menuItem.id);
  assert.equal((await request(menuRoute)).total, 1);
});
