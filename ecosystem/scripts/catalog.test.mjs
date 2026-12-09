import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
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
