import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { applyBlueprint, planBlueprint } from "./installer.mjs";
import { loadBlueprint, validateBlueprint } from "./manifest.mjs";
import { fixtureCms } from "./fixture.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));
const testTheme = { key: "journal", version: "1.0.0", settings: {} };

function activeFixture() {
  return {
    "/v1/extensions/manage": { themes: [{ status: "active", manifest: testTheme }], plugins: [] },
    "/v1/themes/active": { theme_key: "journal", config_json: "{}" },
  };
}

function draftFixture(overrides = {}) {
  return { value: {
    id: "B01", version: "1.0.0", theme: testTheme, plugins: [], environment: [], models: [],
    taxonomies: [], menus: [], media: [], entries: [], ...overrides,
  }, assets: new Map() };
}

function demoEntry(index) {
  return { type: "article", slug: "demo-" + index, title: "Demo " + index, excerpt: "",
    body: "Demo text.", author: "editor", terms: [], meta: {} };
}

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


test("live CMS import resumes after a lost acknowledgement and detects customer edits", { timeout: 35000 }, async t => {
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

  let committedEntry;
  const interrupted = await applyBlueprint(input, async (path, options) => {
    const data = await request(path, options);
    if (path === "/v1/entries" && options?.payload) {
      committedEntry = data;
      throw new Error("Connection closed before receipt");
    }
    return data;
  }, env);
  assert.equal(interrupted.blocked, true);
  assert.equal(interrupted.failedRef, `entry:${committedEntry.content_type_key}/${committedEntry.slug}`);
  assert.ok(interrupted.applied.length > 0);
  assert.equal((await request(`/v1/entries/${committedEntry.id}`)).slug, committedEntry.slug);

  const first = await applyBlueprint(input, request, env);
  assert.equal(first.blocked, false, JSON.stringify(first));
  assert.equal(interrupted.applied.length + 1 + first.applied.length,
    preview.rows.filter(row => row.state === "create").length);
  assert.ok(first.applied.every(action => action.ref !== interrupted.failedRef));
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

test("preflight stops on incoherent pagination before submitting any create", async () => {
  const input = draftFixture({ models: [{ key: "demo-model", fields: {} }] });
  const fullPage = Array.from({ length: 100 }, (_, index) => ({ id: index + 1 }));
  for (const [first, second, expected] of [
    [{ total: -1, items: [] }, null, /Invalid CMS listing/u],
    [{ total: 5001, items: fullPage }, null, /exceeds blueprint preview limit/u],
    [{ total: 101, items: fullPage }, { total: 102, items: [{ id: 101 }, { id: 102 }] }, /changed during preview/u],
    [{ total: 101, items: fullPage }, { total: 101, items: [{ id: 100 }] }, /repeated resource ID/u],
  ]) {
    const responses = activeFixture();
    let requests = 0;
    const request = async (path, options) => {
      assert.equal(options?.payload, undefined);
      if (!path.startsWith("/v1/content-types?")) return responses[path];
      requests += 1;
      return requests === 1 ? first : second;
    };
    await assert.rejects(applyBlueprint(input, request, {}), expected);
    assert.equal(requests, second ? 2 : 1);
  }
});

test("preview reads entries in bounded groups and keeps manifest order", async () => {
  const entries = Array.from({ length: 9 }, (_, index) => demoEntry(index));
  const responses = activeFixture();
  let outstanding = 0;
  let peak = 0;
  const plan = await planBlueprint(draftFixture({ entries }), async (path, options) => {
    assert.equal(options?.payload, undefined);
    if (!path.startsWith("/v1/entries/by-slug/")) return responses[path];
    outstanding += 1;
    peak = Math.max(peak, outstanding);
    await setImmediate();
    outstanding -= 1;
    return null;
  }, {});
  assert.equal(peak, 4);
  assert.deepEqual(plan.summary.rows.map(row => row.identity), entries.map(entry => `article/${entry.slug}`));
});

test("preflight rejects a detail that no longer matches its slug lookup", async () => {
  const responses = activeFixture();
  const entry = demoEntry(1);
  const input = draftFixture({ entries: [entry] });
  await assert.rejects(applyBlueprint(input, async (path, options) => {
    assert.equal(options?.payload, undefined);
    if (path === "/v1/entries/by-slug/article/demo-1") return { id: 3 };
    if (path === "/v1/entries/3") return { ...entry, id: 4, content_type_key: entry.type,
      author_id: entry.author, status: "published", meta_json: { blueprint: input.value.id } };
    return responses[path];
  }, {}), /CMS entry changed during preview for article\/demo-1/u);
});

test("apply returns a fresh conflict after a confirmed write and reports malformed receipts", async () => {
  const entry = demoEntry(1);
  const responses = activeFixture();
  const input = draftFixture({ entries: [entry] });
  let delivered;
  const apply = createResult => applyBlueprint(input, async (path, options) => {
    if (path === "/v1/entries") {
      delivered = { id: 7, ...options.payload, title: "A changed title", meta_json: options.payload.meta };
      return createResult;
    }
    if (path.startsWith("/v1/entries/by-slug/")) return delivered;
    if (path === "/v1/entries/7") return { ...delivered, terms: [] };
    return responses[path];
  }, {});
  const drift = await apply({ id: 7 });
  assert.deepEqual(drift.applied, [{ ref: "entry:article/demo-1", id: 7 }]);
  assert.equal(drift.blocked, true);
  assert.equal(drift.rows[0].state, "conflict");

  delivered = undefined;
  const missingId = await apply(null);
  assert.equal(missingId.blocked, true);
  assert.deepEqual(missingId.applied, []);
  assert.equal(missingId.failedRef, "entry:article/demo-1");
  assert.match(missingId.error, /no resource identifier/u);
});

test("apply keeps a confirmed media ID when the receipt URL blocks dependent writes", async () => {
  const input = draftFixture({ media: [{ key: "cover", file: "cover.webp", alt: "A cover" }],
    entries: [{ ...demoEntry(1), cover: "cover" }] });
  input.assets.set("cover", Buffer.from("fixture"));
  const responses = activeFixture();
  const writes = [];
  const result = await applyBlueprint(input, async (path, options) => {
    if (options?.payload) {
      writes.push(path);
      return { id: 11, storage_path: null };
    }
    if (path.startsWith("/v1/media?")) return { items: [], total: 0 };
    if (path.startsWith("/v1/entries/by-slug/")) return null;
    return responses[path];
  }, {});
  assert.deepEqual(writes, ["/v1/media/upload"]);
  assert.deepEqual(result.applied, [{ ref: "media:cover", id: 11 }]);
  assert.equal(result.blocked, true);
  assert.equal(result.failedRef, "media:cover");
  assert.match(result.error, /invalid media URL/u);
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
