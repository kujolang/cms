import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyThemeDeployment } from "../deployment/qualification.mjs";
import { validateBlueprint } from "../blueprints/manifest.mjs";
import { inspectBlueprintZip, inspectZip, readPackageArchive } from "../../scripts/read-extension-package.mjs";

const ecosystem = fileURLToPath(new URL("../", import.meta.url));
const ledger = JSON.parse(await readFile(resolve(ecosystem, "mission.json"), "utf8"));
const missions = new Map(ledger.missions.map(item => [item.id, item]));
const targets = { theme: 30, plugin: 50, blueprint: 10, infrastructure: 9 };
const validCounts = Object.entries(targets).every(([kind, count]) =>
  ledger.missions.filter(item => item.kind === kind).length === count);
if (ledger.schema !== "kujo.cms.expansion.mission/v1" || missions.size !== ledger.missions.length ||
    missions.size !== Object.values(targets).reduce((total, count) => total + count, 0) || !validCounts) {
  throw new Error("Invalid or duplicate expansion mission records");
}
const sizeLimit = 16 * 1024 * 1024;

function inside(path) {
  const normalized = resolve(ecosystem, path);
  if (!normalized.startsWith(ecosystem.endsWith(sep) ? ecosystem : ecosystem + sep)) {
    throw new Error("Candidate artifact must be inside the ecosystem directory");
  }
  return normalized;
}

async function verifyCandidate(item) {
  if (!item.release) throw new Error("Detached artifact evidence is missing");
  const receipt = JSON.parse(await readFile(inside(item.release.receipt), "utf8"));
  const blueprint = item.kind === "blueprint";
  const label = item.kind[0].toUpperCase() + item.kind.slice(1);
  const scheme = blueprint ? "kujo.cms.blueprint-release/v1" : "kujo.cms.extension-release/v1";
  const identity = blueprint ? receipt.id === item.id : receipt.kind === item.kind && receipt.key === item.release.key;
  const digest = receipt.sha256;
  if (receipt.schema !== scheme || !identity || receipt.version !== item.release.version ||
      !/^[a-z0-9_-][a-z0-9_.-]{1,169}\.zip$/u.test(receipt.artifact ?? "") ||
      !/^[a-f0-9]{64}$/u.test(digest ?? "") || !Number.isSafeInteger(receipt.size_bytes) ||
      receipt.size_bytes < 1 || receipt.size_bytes > sizeLimit) throw new Error("Malformed detached artifact receipt");
  const artifact = inside(item.release.directory + "/" + receipt.artifact);
  const physical = await realpath(artifact);
  if (physical !== artifact) throw new Error("Candidate archive must be a regular file in the configured release directory");
  const bytes = await readPackageArchive(artifact);
  if (bytes.length !== receipt.size_bytes) throw new Error("Artifact size differs from the receipt");
  if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("Artifact digest differs from the receipt");
  const { manifest, fileCount, uncompressedBytes } = blueprint ? inspectBlueprintZip(bytes) : inspectZip(bytes);
  if (blueprint) {
    validateBlueprint(manifest);
    if (manifest.id !== receipt.id || manifest.version !== receipt.version) {
      throw new Error("Blueprint manifest identity differs from the receipt");
    }
  } else if (manifest?.schema !== `kujo.${item.kind}/v1` ||
      manifest.key !== receipt.key || manifest.version !== receipt.version) {
    throw new Error(`${label} manifest identity differs from the receipt`);
  }
  if (fileCount !== receipt.file_count || (!blueprint && uncompressedBytes !== receipt.expanded_bytes)) {
    throw new Error(`${label} archive contents differ from the receipt`);
  }
  return { version: receipt.version, artifact: receipt.artifact, sha256: digest };
}

function coverage(item) {
  if (item.status !== "release_ready") return ["Release acceptance still open"];
  const missing = [];
  if (!item.independent_review) missing.push("Independent review is missing");
  if (!item.checks?.length) missing.push("Acceptance evidence is missing");
  if (item.blockers?.length) missing.push("Release blockers remain open");
  return missing;
}

const localRequirements = new Map();
const candidateArtifacts = [];
const invalidArtifacts = [];
for (const item of ledger.missions) {
  const missing = coverage(item);
  if (item.kind !== "infrastructure") {
    try {
      candidateArtifacts.push({ id: item.id, ...await verifyCandidate(item) });
    } catch (error) {
      missing.push(error.message);
      invalidArtifacts.push({ id: item.id, reason: error.message });
    }
  }
  localRequirements.set(item.id, missing);
}

try {
  const themePins = new Map(candidateArtifacts.filter(artifact => missions.get(artifact.id).kind === "theme")
    .map(artifact => [missions.get(artifact.id).release.key, artifact.sha256]));
  const matrix = JSON.parse(await readFile(inside("evidence/theme-deployment-2026-12-09.json"), "utf8"));
  if (!verifyThemeDeployment(matrix, themePins)) throw new Error("Invalid deployment receipt");
} catch {
  localRequirements.get("F04").push("No complete theme deployment receipt matches the current verified ZIPs");
}

const eligible = new Set([...localRequirements].filter(([, reasons]) => reasons.length === 0).map(([id]) => id));
const proven = new Set();
let changed = true;
while (changed) {
  changed = false;
  for (const id of eligible) {
    if ((missions.get(id).requires ?? []).every(dependency => proven.has(dependency))) {
      proven.add(id);
      eligible.delete(id);
      changed = true;
    }
  }
}
const certified = [...proven];
const pending = ledger.missions.filter(item => !proven.has(item.id)).map(item => ({
  id: item.id, name: item.name, status: item.status,
  reasons: [
    ...localRequirements.get(item.id),
    ...(item.requires ?? []).filter(id => !proven.has(id)).map(id => "Uncertified dependency " + id),
  ],
  blockers: item.blockers ?? [],
}));

const summary = { target: ledger.missions.length, certified, pending, candidateArtifacts, invalidArtifacts };
if (process.argv.includes("--summary")) {
  process.stdout.write(JSON.stringify({
    certified: certified.length, pending: pending.length, candidateArtifacts: candidateArtifacts.length, invalidArtifacts,
    byKind: Object.fromEntries(Object.entries(targets).map(([kind, target]) => [kind, {
      target,
      certified: certified.filter(id => missions.get(id).kind === kind).length,
      verified_artifacts: candidateArtifacts.filter(item => missions.get(item.id).kind === kind).length,
    }])),
  }, null, 2) + "\n");
} else {
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
}
if (invalidArtifacts.length || (pending.length && !process.argv.includes("--artifact-check"))) process.exitCode = 1;
