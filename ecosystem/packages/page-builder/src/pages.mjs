import { createHash } from "node:crypto";
import { schema, validateDocument } from "../public/blocks.mjs";

export class PageError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const layoutNames = ["standard", "narrow", "wide"];
const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function page(entry) {
  if (entry?.status !== "draft") throw new PageError(409, "Open a CMS draft to compose a page");
  const meta = JSON.parse(entry.meta_json ?? "{}");
  let document = meta.blocks ?? { schema, blocks: [] };
  let repairRequired = false;
  try { validateDocument(document); }
  catch {
    document = { schema, blocks: [] };
    repairRequired = true;
  }
  const layout = layoutNames.includes(meta.page_builder?.layout) ? meta.page_builder.layout : "standard";
  return { meta, document, layout, repairRequired, row: entry, revision: fingerprint([entry.updated_at, meta]) };
}
function preview(current) {
  return { id: current.row.id, title: current.row.title, document: current.document, layout: current.layout,
    revision: current.revision, status: "draft", ...(current.repairRequired && { repair_required: true }) };
}
export function pageEditor(cms) {
  return {
    async get(id) { return preview(page(await cms("/v1/entries/" + id))); },
    async save(id, input) {
      if (!input || Array.isArray(input) || Object.keys(input).length !== 3 ||
          !layoutNames.includes(input.layout) || typeof input.revision !== "string") throw new PageError(400, "Invalid draft composition");
      try { validateDocument(input.document); } catch (error) { throw new PageError(400, error.message); }
      const current = page(await cms("/v1/entries/" + id));
      if (current.revision !== input.revision) throw new PageError(409, "The CMS draft changed; reload before saving");
      if (!current.repairRequired && fingerprint(input.document) === fingerprint(current.document) && input.layout === current.layout) {
        return { ...preview(current), saved: false };
      }
      const next = {
        ...current.meta, blocks: input.document, page_builder: { layout: input.layout },
      };
      const written = await cms("/v1/entries/" + id + "/compose", "PATCH", {
        expected_updated_at: current.row.updated_at, entry: { meta: next }, revision_note: "page_builder.compose",
      });
      return { ...preview(page(written.entry)), saved: true, revision_id: written.revision.id };
    },
  };
}
