import { createHash } from "node:crypto";

export class ImportError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const slug = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const entrySlug = /^(?!.*(--|__))[a-z0-9][a-z0-9_-]{1,63}$/u;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function text(value, min, max) {
  return typeof value === "string" && value.trim().length >= min && value.length <= max && !/\x00/u.test(value);
}

export function parseImport(input) {
  if (!input || input.schema !== "kujo.cms.draft-import/v1" || Object.keys(input).length !== 2 ||
      !Array.isArray(input.entries) || input.entries.length < 1 || input.entries.length > 100) {
    throw new ImportError(400, "Invalid portable draft import");
  }
  const seen = new Set();
  return Array.from(input.entries, item => {
    if (!item || Array.isArray(item) || typeof item !== "object" || Object.keys(item).length !== 5 ||
        typeof item.type !== "string" || !slug.test(item.type) || typeof item.slug !== "string" || !entrySlug.test(item.slug) ||
        !text(item.title, 2, 180) || !text(item.excerpt, 0, 600) || !text(item.body, 1, 32000)) {
      throw new ImportError(400, "Invalid imported entry");
    }
    const key = item.type + "/" + item.slug;
    if (seen.has(key)) throw new ImportError(409, "Duplicate type and slug in the source");
    seen.add(key);
    return { content_type_key: item.type, slug: item.slug, title: item.title.trim(),
      excerpt: item.excerpt.trim(), body: item.body, status: "draft" };
  });
}

export function workflow(cms) {
  async function inspect(entry) {
    const current = await cms("/v1/entries/by-slug/" + entry.content_type_key + "/" + entry.slug, undefined, { missing: true });
    const source = hash(entry);
    if (!current) return { operation: "create", entry, source };
    let receipt;
    try { receipt = JSON.parse(current.meta_json ?? "{}")?.draft_import; }
    catch { return { operation: "conflict", entry, source, id: current.id }; }
    const reused = receipt?.sha256 === source && current.status === "draft";
    return { operation: reused ? "reused" : "conflict", entry, source, id: current.id,
      edited: reused && ["title", "excerpt", "body"].some(field => current[field] !== entry[field]) };
  }
  async function plan(input) {
    const entries = parseImport(input);
    const types = await cms("/v1/content-types?limit=200");
    const keys = new Set(types.items?.map(item => item.type_key));
    if (entries.some(entry => !keys.has(entry.content_type_key))) throw new ImportError(409, "Register the target CMS content types first");
    const operations = [];
    for (let offset = 0; offset < entries.length; offset += 5) {
      const batch = await Promise.allSettled(entries.slice(offset, offset + 5).map(inspect));
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason;
        operations.push(result.value);
      }
    }
    return { digest: hash(entries), operations };
  }
  const brief = ({ operation, entry, source, id, edited }) => ({ operation, type: entry.content_type_key,
    slug: entry.slug, title: entry.title, sha256: source, ...(id && { id }), ...(edited && { edited: true }) });
  return {
    async preview(input) {
      const overview = await plan(input);
      return { plan: overview.digest, operations: overview.operations.map(brief) };
    },
    async apply(input, token) {
      const overview = await plan(input);
      if (overview.digest !== token || overview.operations.some(item => item.operation === "conflict")) {
        throw new ImportError(409, "Import preview is stale or has conflicting existing entries");
      }
      const receipts = [];
      for (const original of overview.operations) {
        const item = await inspect(original.entry);
        if (item.operation === "conflict") {
          return { applied: false, plan: overview.digest, receipts, blocker: brief(item) };
        }
        if (item.operation === "reused") { receipts.push(brief(item)); continue; }
        try {
          const entry = await cms("/v1/entries", {
            ...item.entry, meta: { draft_import: { schema: "kujo.cms.draft-import-receipt/v1", sha256: item.source, plan: overview.digest } },
          }, { replay: item.source });
          receipts.push(brief({ ...item, id: entry.id }));
        } catch (error) {
          if (error.status !== 409) throw error;
          const winner = await inspect(item.entry);
          if (winner.operation === "create") throw error;
          if (winner.operation === "conflict") return { applied: false, plan: overview.digest, receipts, blocker: brief(winner) };
          receipts.push(brief(winner));
        }
      }
      return { applied: true, plan: overview.digest, receipts };
    },
  };
}
