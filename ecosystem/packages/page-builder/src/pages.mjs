import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { schema, validateDocument } from "../public/blocks.mjs";

export class PageError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const layoutNames = ["standard", "narrow", "wide"];
const digest = value => createHash("sha256").update(value).digest("hex");
const composeFields = ["id", "content_type_key", "slug", "title", "excerpt", "body", "status", "meta_json", "author_id", "published_at", "unpublish_at"];
function composeHash(entry) {
  const terms = (entry.terms ?? []).map(term => term.id).sort((a, b) => a - b);
  const fields = composeFields.map(field => digest(entry[field] == null ? "n" : "v" + String(entry[field])));
  return digest(fields.join("") + ":" + terms.join(","));
}
function object(value) { return value && typeof value === "object" && !Array.isArray(value); }

function page(entry, id) {
  if (entry && String(entry.id) !== String(id)) throw new PageError(503, "CMS returned a different draft");
  if (entry?.status !== "draft") throw new PageError(409, "Open a CMS draft to compose a page");
  let meta;
  try { meta = JSON.parse(entry.meta_json ?? "{}"); }
  catch { throw new PageError(409, "Repair the entry metadata in CMS before composing this page"); }
  if (!object(meta)) throw new PageError(409, "Entry metadata must be a JSON object");
  let document = Object.hasOwn(meta, "blocks") ? meta.blocks : { schema, blocks: [] };
  let repairRequired = false;
  try { validateDocument(document); }
  catch {
    document = { schema, blocks: [] };
    repairRequired = true;
  }
  const layout = layoutNames.includes(meta.page_builder?.layout) ? meta.page_builder.layout : "standard";
  const contentHash = composeHash(entry);
  return { meta, document, layout, repairRequired, row: entry, contentHash, revision: digest(String(entry.updated_at) + ":" + contentHash) };
}
function preview(current) {
  return { id: current.row.id, title: current.row.title, document: current.document, layout: current.layout,
    revision: current.revision, status: "draft", ...(current.repairRequired && { repair_required: true }) };
}
export function pageEditor(cms) {
  return {
    async get(id) { return preview(page(await cms("/v1/entries/" + id), id)); },
    async save(id, input) {
      if (!input || Array.isArray(input) || Object.keys(input).length !== 3 ||
          !layoutNames.includes(input.layout) || typeof input.revision !== "string") throw new PageError(400, "Invalid draft composition");
      try { validateDocument(input.document); } catch (error) { throw new PageError(400, error.message); }
      const current = page(await cms("/v1/entries/" + id), id);
      if (current.revision !== input.revision) throw new PageError(409, "The CMS draft changed; reload before saving");
      if (!current.repairRequired && isDeepStrictEqual(input.document, current.document) && input.layout === current.layout) {
        return { ...preview(current), saved: false };
      }
      const next = {
        ...current.meta, blocks: input.document,
        page_builder: { ...(object(current.meta.page_builder) ? current.meta.page_builder : {}), layout: input.layout },
      };
      const written = await cms("/v1/entries/" + id + "/compose", "PATCH", {
        expected_updated_at: current.row.updated_at, expected_entry_sha256: current.contentHash, entry: { meta: next }, revision_note: "page_builder.compose",
      });
      return { ...preview(page(written.entry, id)), saved: true, revision_id: written.revision.id };
    },
  };
}
