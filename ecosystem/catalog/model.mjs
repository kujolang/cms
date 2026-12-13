const runtimes = new Set(["browser", "connector", "hybrid", "webhook"]);
const kinds = new Set(["theme", "plugin", "blueprint"]);
const verification = new Set(["verified", "unverified"]);
const linkFields = ["documentation_url", "source_url", "demo_url", "screenshot_url", "artifact_url"];
const slug = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const boundedText = (value, length) => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= length;

function catalogLink(value, base) {
  if (!boundedText(value, 2048)) throw new Error("Invalid catalog URL");
  const url = new URL(value, base);
  if (url.username || url.password || (url.protocol !== "https:" && url.origin !== base.origin)) {
    throw new Error("Catalog links must use HTTPS or the catalog origin");
  }
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("Invalid catalog URL protocol");
  return url.href;
}

function parseOperator(value, kind) {
  if (value === undefined) return undefined;
  if (!value || kind !== "plugin" || !runtimes.has(value.runtime) ||
      !Array.isArray(value.capabilities) || value.capabilities.length > 100 ||
      Array.from(value.capabilities).some(item => !boundedText(item, 128)) ||
      !Number.isInteger(value.abilities) || value.abilities < 0 || value.abilities > 50 ||
      !Number.isInteger(value.connectors) || value.connectors < 0 || value.connectors > 20) {
    throw new Error("Invalid plugin operating details");
  }
  return { runtime: value.runtime, capabilities: [...value.capabilities], abilities: value.abilities, connectors: value.connectors };
}

export function parseCatalog(value, catalogUrl) {
  if (value?.schema !== "kujo.cms.catalog/v1" || !Array.isArray(value.packages) || value.packages.length > 250) {
    throw new Error("Unsupported extension catalog");
  }
  const base = new URL(catalogUrl);
  const versions = new Set();
  return value.packages.map(entry => {
    if (!entry || !kinds.has(entry.kind) || !slug.test(entry.key ?? "") ||
        typeof entry.key !== "string" || typeof entry.version !== "string" || !semver.test(entry.version) ||
        !boundedText(entry.name, 120) || !boundedText(entry.description, 600) ||
        !boundedText(entry.category, 80) || !boundedText(entry.cms_compatibility, 160) ||
        !verification.has(entry.verification) || typeof entry.updated_at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(entry.updated_at) ||
        !Array.isArray(entry.dependencies) || entry.dependencies.length > 30 ||
        entry.dependencies.some(key => typeof key !== "string" || !slug.test(key))) {
      throw new Error("Invalid extension catalog entry");
    }
    if (entry.artifact_url !== undefined || entry.sha256 !== undefined) {
      if (typeof entry.sha256 !== "string" || !/^[a-f\d]{64}$/.test(entry.sha256) || !entry.artifact_url) {
        throw new Error("Downloadable packages require a detached SHA-256 digest");
      }
      if (new URL(entry.artifact_url, base).pathname.includes("/latest/")) {
        throw new Error("Downloadable packages require version-specific URLs");
      }
    }
    const operator = parseOperator(entry.operator, entry.kind);
    const identity = `${entry.kind}/${entry.key}@${entry.version}`;
    if (versions.has(identity)) throw new Error("Duplicate extension release");
    versions.add(identity);
    const links = Object.fromEntries(linkFields.filter(field => entry[field] !== undefined)
      .map(field => [field, catalogLink(entry[field], base)]));
    const { kind, key, version, name, description, category, cms_compatibility, verification: status, updated_at, dependencies, sha256 } = entry;
    return { kind, key, version, name, description, category, cms_compatibility, verification: status, updated_at, dependencies, sha256, ...links, ...(operator && { operator }) };
  });
}

export function filterCatalog(entries, { search = "", kind = "", category = "" } = {}) {
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return entries.filter(entry => {
    if ((kind && kind !== entry.kind) || (category && category !== entry.category)) return false;
    const contents = [entry.name, entry.key, entry.description, entry.category, ...entry.dependencies, ...(entry.operator?.capabilities ?? [])].join(" ").toLowerCase();
    return terms.every(term => contents.includes(term));
  });
}
