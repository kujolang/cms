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
  async function confirmTypes(entries) {
    const pending = new Set(entries.map(entry => entry.content_type_key));
    const limit = 200;
    const maximum = 10_000;
    const seen = new Set();
    let expectedTotal;
    for (let offset = 0; offset < maximum;) {
      const list = await cms("/v1/content-types?" + new URLSearchParams({ limit, offset }));
      if (!Array.isArray(list?.items) || list.items.length > limit ||
          (list.offset !== undefined && list.offset !== offset) ||
          (list.total !== undefined && (!Number.isSafeInteger(list.total) || list.total < offset + list.items.length))) {
        throw new ImportError(503, "CMS content type inventory is unavailable");
      }
      if (expectedTotal !== undefined && list.total !== expectedTotal) {
        throw new ImportError(503, "CMS content type inventory changed while paging");
      }
      expectedTotal = list.total;
      for (const item of list.items) {
        const key = item?.type_key;
        if (typeof key !== "string" || seen.has(key)) throw new ImportError(503, "CMS content type inventory changed while paging");
        seen.add(key);
        pending.delete(key);
      }
      if (!pending.size) return;
      offset += list.items.length;
      if ((list.total === undefined && list.items.length < limit) || offset === list.total) {
        throw new ImportError(409, "Register the target CMS content types first");
      }
      if (!list.items.length) throw new ImportError(503, "CMS content type inventory did not advance");
    }
    throw new ImportError(503, "CMS content type inventory exceeds the import review limit");
  }
  async function plan(input) {
    const entries = parseImport(input);
    await confirmTypes(entries);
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
    async progress(input, token) {
      const overview = await plan(input);
      if (overview.digest !== token) throw new ImportError(409, "Import source has changed. Preview it again.");
      const totals = { imported: 0, pending: 0, conflicts: 0, edited: 0 };
      const records = overview.operations.map(({operation, entry, source, id, edited}, index) => {
        const state = operation === "reused" ? "imported" : operation === "create" ? "pending" : "conflicts";
        totals[state]++;
        if (edited) totals.edited++;
        return { position: index + 1, type: entry.content_type_key, slug: entry.slug, sha256: source,
          state: state === "conflicts" ? "conflict" : state, ...(id && {id}), ...(edited && {edited:true}) };
      });
      return { plan: overview.digest, totals, records, complete: totals.imported === records.length,
        resumable: totals.pending > 0 && totals.conflicts === 0 };
    },
    async apply(input, token) {
      const overview = await plan(input);
      if (overview.digest !== token || overview.operations.some(item => item.operation === "conflict")) {
        throw new ImportError(409, "Import preview is stale or has conflicting existing entries");
      }
      const receipts = [];
      for (const original of overview.operations) {
        try {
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
        } catch (error) {
          if (error instanceof ImportError && error.status < 500 && error.status !== 429) throw error;
          return {applied:false, interrupted:true, plan:overview.digest, receipts,
            unconfirmed: {position:receipts.length + 1, slug:original.entry.slug, sha256:original.source}};
        }
      }
      return { applied: true, plan: overview.digest, receipts };
    },
  };
}
