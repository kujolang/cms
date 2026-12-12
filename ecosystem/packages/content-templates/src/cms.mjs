import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { prepareTemplate } from "./templates.mjs";
import { fetchJson, origin } from "./http.mjs";

export function createTemplateWorkflow({ cmsOrigin, bearer }) {
  const base = origin(cmsOrigin);
  if (typeof bearer !== "string" || !bearer.trim()) throw new Error("A scoped CMS bearer is required.");
  const headers = { authorization: "Bearer " + bearer };

  return async function prepare({ definition, inputs, slug, apply = false, expectedSignature }) {
    if (typeof apply !== "boolean") throw new Error("apply must be a boolean.");
    const entry = prepareTemplate(definition, inputs, slug);
    const signature = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
    if (expectedSignature !== undefined && expectedSignature !== signature) throw new Error("Content has changed since preview.");
    entry.meta.template.signature = signature;

    const entryUrl = base + "/v1/entries/by-slug/" + encodeURIComponent(entry.content_type_key) + "/" + encodeURIComponent(entry.slug);
    const responseLimit = 512 * 1024;
    const lookup = await fetchJson(entryUrl, { headers, maxBytes: responseLimit });
    const result = { signature, entry, applied: false, reused: false };
    if (lookup.status === 200 && lookup.data?.ok === true) {
      const current = lookup.data.data;
      const entryId = current?.id;
      if (!Number.isSafeInteger(entryId) || entryId <= 0) throw new Error("CMS lookup returned an invalid entry receipt.");
      let previous;
      try { previous = JSON.parse(current.meta_json); } catch { /* Other entries may have legacy metadata. */ }
      if (previous?.template?.signature === signature) {
        const edited = ["title", "excerpt", "body", "status"].some(field => current[field] !== entry[field]) ||
          Object.entries(entry.meta).some(([key, value]) => !isDeepStrictEqual(previous[key], value));
        return { ...result, reused: true, entry_id: entryId, ...(edited && { edited: true }) };
      }
      const error = new Error("An existing entry already owns the requested content type and slug.");
      error.status = 409;
      throw error;
    }
    if (lookup.status !== 404) throw new Error("CMS lookup returned HTTP " + lookup.status + ".");
    if (!apply) return result;

    const created = await fetchJson(base + "/v1/entries", {
      method: "POST", maxBytes: responseLimit, body: JSON.stringify(entry),
      headers: { ...headers, "content-type": "application/json", "idempotency-key": "content-template-" + signature },
    });
    if (created.status !== 201 || created.data?.ok !== true) {
      const error = new Error("CMS entry creation returned HTTP " + created.status + ".");
      error.status = created.status;
      throw error;
    }
    const entryId = Number(created.data.data.id ?? created.data.data.idempotency?.target_id);
    if (!Number.isSafeInteger(entryId) || entryId <= 0) throw new Error("CMS entry creation returned an invalid receipt.");
    return { ...result, applied: !created.data.data.idempotency?.replayed,
      reused: created.data.data.idempotency?.replayed === true, entry_id: entryId };
  };
}
