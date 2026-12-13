import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyThemeDeployment } from "../deployment/qualification.mjs";
import { filterCatalog, parseCatalog } from "../catalog/model.mjs";

const raw = JSON.parse(readFileSync(new URL("../catalog/catalog.json", import.meta.url), "utf8"));
const url = new URL("https://catalog.example/extensions/catalog.json");
const entries = parseCatalog(raw, url);

test("catalog searches features and combines kind and category filters", () => {
  assert.deepEqual(filterCatalog(entries, { search: "FORM moderation", kind: "plugin" }).map(item => item.key), ["contact_form"]);
  assert.deepEqual(filterCatalog(entries, { category: "Publishing" }).map(item => item.key), ["field_notes"]);
  assert.equal(filterCatalog(entries, { category: "Publishing", kind: "plugin" }).length, 0);
});

test("catalog resolves local private-distribution references", () => {
  const data = structuredClone(raw);
  data.packages[1].artifact_url = "./releases/1.0.1/contact-form.zip";
  assert.equal(parseCatalog(data, url)[1].artifact_url, "https://catalog.example/extensions/releases/1.0.1/contact-form.zip");
});

test("catalog rejects duplicate release identities and invalid download metadata", () => {
  const data = structuredClone(raw);
  data.packages.push(data.packages[0]);
  assert.throws(() => parseCatalog(data, url), /Duplicate/);
  for (const replacement of [
    { artifact_url: "https://example.com/releases/latest/download/a.zip" },
    { artifact_url: "javascript:alert(1)" },
    { artifact_url: "https://user:password@example.com/download/a.zip" },
    { sha256: undefined },
  ]) {
    assert.throws(() => parseCatalog({ ...raw, packages: [{ ...raw.packages[1], ...replacement }] }, url));
  }
});

test("expansion mission covers all 90 identities and has an acyclic dependency graph", () => {
  const ledger = JSON.parse(readFileSync(new URL("../mission.json", import.meta.url), "utf8"));
  const nodes = new Map(ledger.missions.map(mission => [mission.id, mission]));
  assert.equal(nodes.size, ledger.missions.length);
  for (const [prefix, count] of [["T", 30], ["P", 50], ["B", 10]]) {
    const expected = Array.from({ length: count }, (_, index) => prefix + String(index + 1).padStart(2, "0"));
    assert.deepEqual([...nodes.keys()].filter(id => id.startsWith(prefix)), expected);
  }
  const state = new Map();
  function visit(id) {
    assert(nodes.has(id), `Unknown dependency ${id}`);
    assert.notEqual(state.get(id), "visiting", `Dependency cycle at ${id}`);
    if (state.get(id) === "visited") return;
    state.set(id, "visiting");
    for (const dependency of nodes.get(id).requires) visit(dependency);
    state.set(id, "visited");
  }
  for (const id of nodes.keys()) visit(id);
});

test("every mission has an exact acceptance criterion in its Kujo Spec contract", () => {
  const ledger = JSON.parse(readFileSync(new URL("../mission.json", import.meta.url), "utf8"));
  for (const kind of ["infrastructure", "theme", "plugin", "blueprint"]) {
    const spec = JSON.parse(readFileSync(new URL(`../specs/expansion-${kind}.spec.json`, import.meta.url), "utf8"));
    assert.deepEqual(spec.acceptance_criteria, ledger.missions.filter(item => item.kind === kind)
      .map(item => item.id + " " + item.acceptance));
  }
});

test("blueprint certification depends on every required package in the versioned manifest", () => {
  const { missions } = JSON.parse(readFileSync(new URL("../mission.json", import.meta.url), "utf8"));
  const packages = new Map(missions.filter(item => item.release?.key).map(item => [item.release.key, item]));
  for (const mission of missions.filter(item => item.kind === "blueprint")) {
    const path = mission.artifacts.find(artifact => artifact.endsWith("/blueprint.json"));
    const manifest = JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
    assert.equal(manifest.id, mission.id);
    for (const required of [manifest.theme, ...manifest.plugins.filter(plugin => plugin.required)]) {
      const extension = packages.get(required.key);
      assert.equal(extension?.release.version, required.version, `${mission.id} needs ${required.key}@${required.version}`);
      assert.ok(mission.requires.includes(extension.id), `${mission.id} omits ${extension.id} from its certification dependencies`);
    }
  }
});

test("live theme deployment evidence binds all 30 current exact pins and required outcomes", () => {
  const { missions } = JSON.parse(readFileSync(new URL("../mission.json", import.meta.url)));
  const evidence = JSON.parse(readFileSync(new URL("../evidence/theme-deployment-current.json", import.meta.url)));
  const pins = new Map(missions.filter(item => item.kind === "theme").map(item => [
    item.release.key, JSON.parse(readFileSync(new URL("../" + item.release.receipt, import.meta.url))).sha256,
  ]));
  assert.equal(verifyThemeDeployment(evidence, pins), true);
  const stale = new Map(pins);
  stale.set(evidence.candidates[0].key, "a".repeat(64));
  assert.equal(verifyThemeDeployment(evidence, stale), false);
  const duplicates = structuredClone(evidence);
  duplicates.candidates[1] = duplicates.candidates[0];
  assert.equal(verifyThemeDeployment(duplicates, pins), false);
  const omission = structuredClone(evidence);
  omission.candidates[0].verified = omission.candidates[0].verified.filter(item => item !== "rollback");
  assert.equal(verifyThemeDeployment(omission, pins), false);
});

test("plugin operating details are searchable and bounded by the catalog contract", () => {
  const plugin = { ...raw.packages[1], operator: { runtime: "hybrid", capabilities: ["forms.publish"], abilities: 2, connectors: 1 } };
  const data = { ...raw, packages: [plugin] };
  assert.deepEqual(filterCatalog(parseCatalog(data, url), { search: "forms.publish" })[0].operator, plugin.operator);
  assert.throws(() => parseCatalog({ ...data, packages: [{ ...plugin, operator: { ...plugin.operator, connectors: 21 } }] }, url), /operating details/u);
});
