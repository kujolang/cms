import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const kitKeys = new Set([
  "academy", "agency", "archive", "athletic", "backstage", "blueprint", "byline", "cause",
  "collective", "counsel", "dispatch", "editorial", "estate", "foundation", "frequency",
  "index", "launchpad", "ledger", "practice", "signal", "studio", "table", "thread",
  "tradesman", "venue",
]);
const storefronts = new Set(["digital-goods", "merchant", "supply"]);
const kitBuild = "node --check server.mjs && node --check app/theme.mjs";
const relationshipFields = [
  "dependencies", "devDependencies", "optionalDependencies", "peerDependencies",
  "bundleDependencies", "bundledDependencies", "workspaces", "overrides",
];
const profiles = new Map([
  ["journal", {
    runtimePrefix: "JOURNAL",
    install: "npm ci --offline --ignore-scripts --no-audit --no-fund --cache /tmp/npm",
    build: "node scripts/build.mjs",
  }],
  ["theme-kit", {
    runtimePrefix: "THEME",
    install: null,
    build: kitBuild,
  }],
  ["theme-market", {
    runtimePrefix: "THEME",
    install: null,
    build: kitBuild + " && node --check app/store.mjs",
  }],
  ["theme-storefront", {
    runtimePrefix: "THEME",
    install: null,
    build: kitBuild + " && node --check app/store.mjs && node --check public/cart.js",
  }],
]);

export function profileForTheme(key) {
  if (key === "journal") return "journal";
  if (storefronts.has(key)) return "theme-storefront";
  if (key === "market") return "theme-market";
  return kitKeys.has(key) ? "theme-kit" : null;
}

export function themeProfile(name) {
  const profile = profiles.get(name);
  if (!profile) throw new Error("Unknown reviewed theme deployment profile.");
  return profile;
}

async function file(root, path, maximum) {
  const metadata = await stat(join(root, path));
  if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximum) {
    throw new Error("Invalid reviewed theme profile file: " + path);
  }
}

async function metadata(root, path) {
  await file(root, path, 128 * 1024);
  return JSON.parse(await readFile(join(root, path), "utf8"));
}

async function exists(root, path) {
  try { await stat(join(root, path)); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function hasDependencies(value) {
  return relationshipFields.some((key) => {
    const field = value?.[key];
    return field !== undefined && (field === null || typeof field !== "object" || Object.keys(field).length !== 0);
  });
}

export async function verifyThemeProfile(root, release) {
  const name = profileForTheme(release.key);
  if (!name) throw new Error("The theme key is outside the reviewed deployment profiles.");
  const profile = themeProfile(name);
  const manifest = await metadata(root, "kujo-theme.json");
  const pkg = await metadata(root, "package.json");
  if (manifest.key !== release.key || manifest.version !== release.version ||
      manifest.entrypoints?.web !== "server.mjs" ||
      (manifest.entrypoints.preview !== undefined && manifest.entrypoints.preview !== "server.mjs") ||
      pkg.name !== `cms-${release.key}-theme` || pkg.version !== release.version || pkg.type !== "module" ||
      hasDependencies(pkg) || pkg.scripts?.test !== "node --test" || pkg.scripts.build !== profile.build ||
      ["pretest", "posttest", "prebuild", "postbuild"].some((key) => Object.hasOwn(pkg.scripts, key)) ||
      await exists(root, "npm-shrinkwrap.json") || await exists(root, ".npmrc") || await exists(root, "node_modules")) {
    throw new Error("The theme differs from its reviewed entrypoint, source build or zero-dependency policy.");
  }
  await file(root, "server.mjs", 256 * 1024);
  if (name === "journal") {
    const lock = await metadata(root, "package-lock.json");
    const entry = lock.packages?.[""];
    if (lock.lockfileVersion !== 3 || Object.keys(lock.packages ?? {}).length !== 1 || !entry ||
        lock.name !== pkg.name || lock.version !== pkg.version ||
        entry.name !== pkg.name || entry.version !== pkg.version || hasDependencies(lock) || hasDependencies(entry)) {
      throw new Error("Journal needs its reviewed zero-dependency npm lockfile.");
    }
  } else {
    if (await exists(root, "package-lock.json")) {
      throw new Error("The reviewed theme-kit profile does not install npm dependencies.");
    }
    await Promise.all([
      file(root, "app/theme.mjs", 256 * 1024),
      file(root, "kit.mjs", 16 * 1024),
      file(root, "_theme-kit/index.mjs", 256 * 1024),
      file(root, "_theme-kit/server.mjs", 256 * 1024),
      ...(name !== "theme-kit" ? [file(root, "app/store.mjs", 256 * 1024)] : []),
      ...(name === "theme-storefront" ? [file(root, "public/cart.js", 256 * 1024)] : []),
    ]);
  }
  return name;
}
