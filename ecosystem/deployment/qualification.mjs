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

export function verifyThemeDeployment(receipt, releasePins) {
  const baseline = releasePins.get("journal");
  const checks = ["isolated_build", "published_preview", "pinned_promotion", "anonymous_draft_exclusion", "rollback", "unchanged_content"];
  if (!receipt || receipt.schema !== "kujo.cms.theme-deployment-matrix/v1" ||
      !/^[a-f0-9]{40}$/u.test(receipt.source_commit) ||
      !/^https:\/\/github\.com\/kujolang\/cms\/actions\/runs\/[0-9]+$/u.test(receipt.run) ||
      !/^wc-[a-f0-9]{32}$/u.test(receipt.workcell_receipt) ||
      releasePins.size !== 30 || !baseline || receipt.baseline?.key !== "journal" || receipt.baseline?.archive_sha256 !== baseline ||
      !Array.isArray(receipt.candidates) || receipt.candidates.length !== 29) return false;
  const missing = new Set(releasePins.keys());
  missing.delete("journal");
  for (const candidate of receipt.candidates) {
    if (!candidate || !missing.delete(candidate.key) ||
        candidate.schema !== "kujo.cms.theme-deployment-qualification/v1" ||
        candidate.archive_sha256 !== releasePins.get(candidate.key) || candidate.baseline_sha256 !== baseline ||
        !/^sha256:[a-f0-9]{64}$/u.test(candidate.image) ||
        !Array.isArray(candidate.verified) || !checks.every(check => candidate.verified.includes(check))) return false;
  }
  return missing.size === 0;
}
