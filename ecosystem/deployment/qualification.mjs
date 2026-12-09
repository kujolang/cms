import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const packages = new URL("../packages/", import.meta.url);
const homeFixtures = {
  backstage: "dark-water-sessions",
  byline: "a-map-of-low-water",
  dispatch: "dispatch-market-winter",
  editorial: "the-public-life",
  signal: "going-the-long-way",
};
const shardCount = 6;

export function qualificationTargets(shard) {
  assert.match(shard ?? "", /^[0-5]$/u, "Choose a qualification shard from 0 through 5");
  const folders = readdirSync(packages, { withFileTypes: true }).filter(entry =>
    entry.isDirectory() && /^[a-z0-9-]+-theme$/u.test(entry.name) && entry.name !== "journal-theme")
    .map(entry => entry.name).sort();
  assert.equal(folders.length, 29, "Qualify every supported theme against Journal");
  return folders.filter((_, index) => index % shardCount === Number(shard)).map(folder => {
    const root = new URL(folder + "/", packages);
    const manifest = JSON.parse(readFileSync(new URL("kujo-theme.json", root)));
    const demo = JSON.parse(readFileSync(new URL("demo/content.json", root)));
    const entry = demo.entries.find(row => row.slug === (homeFixtures[manifest.key] ?? manifest.key + "-home"));
    assert.ok(entry?.title, folder + " needs a published fixture visible on the home page");
    const style = manifest.assets.styles[0];
    assert.match(style, /^public\/[a-z0-9-]+\.css$/u);
    return { folder, key: manifest.key, entry, stylesheet: style.replace("public/", "/assets/") };
  });
}
