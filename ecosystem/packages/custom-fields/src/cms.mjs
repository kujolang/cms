import { isDeepStrictEqual } from "node:util";
import { InvalidFields, isObject, validateFields } from "./fields.mjs";
import { fetchJson, origin } from "./http.mjs";

function positive(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Expected a positive CMS numeric ID.");
}

export function createFieldWorkflow({ cmsOrigin, bearer }) {
  const base = origin(cmsOrigin);
  if (typeof bearer !== "string" || !bearer.trim()) throw new Error("A scoped CMS bearer is required.");

  async function cms(path, { method = "GET", body, anonymous = false, signal } = {}) {
    const headers = anonymous ? {} : { authorization: "Bearer " + bearer };
    if (body) headers["content-type"] = "application/json";
    const reply = await fetchJson(base + path, {
      headers, method, body: body ? JSON.stringify(body) : undefined, signal, maxBytes: 2 * 1024 * 1024,
    });
    if (reply.status < 200 || reply.status >= 300 || reply.data?.ok !== true) {
      const error = new Error("CMS operation returned HTTP " + reply.status + ".");
      error.status = reply.status;
      throw error;
    }
    return reply.data.data;
  }

  return async function applyFields({ entryId, contentTypeId, values, apply = false, expectedVersion }) {
    positive(entryId);
    positive(contentTypeId);
    if (typeof apply !== "boolean") throw new Error("apply must be a boolean.");
    const signal = AbortSignal.timeout(12_000);
    const [entry, model] = await Promise.all([
      cms("/v1/entries/" + entryId, { signal }),
      cms("/v1/content-types/" + contentTypeId, { signal }),
    ]);
    if (entry.content_type_key !== model.type_key) throw new Error("The entry and custom field model have different types.");
    const version = String(entry.updated_at ?? "");
    if (!version || (expectedVersion !== undefined && version !== String(expectedVersion))) {
      const error = new Error("The entry changed since preview.");
      error.status = 409;
      throw error;
    }

    const supports = JSON.parse(model.supports_json ?? "{}");
    const meta = JSON.parse(entry.meta_json ?? "{}");
    if (!isObject(meta)) throw new Error("The entry metadata must be a JSON object.");
    const checked = validateFields(supports?.custom_fields, values);
    const publicDestination = ["published", "scheduled"].includes(entry.status);
    const resolved = new Map();
    for (const item of checked.references) {
      const key = item.kind + ":" + item.id;
      if (!resolved.has(key)) resolved.set(key, item);
    }
    const targets = new Map();
    const references = [...resolved.entries()];
    for (let offset = 0; offset < references.length; offset += 5) {
      await Promise.all(references.slice(offset, offset + 5).map(async ([key, item]) => {
        const media = item.kind === "media";
        try {
          const resource = await cms((media ? "/v1/media/" : "/v1/entries/") + item.id,
            { anonymous: media || publicDestination, signal });
          targets.set(key, resource);
        } catch (error) {
          if (error.status === 404) throw new InvalidFields(item.path, "referenced CMS resource is unavailable");
          throw error;
        }
      }));
    }
    for (const item of checked.references) {
      const resource = targets.get(item.kind + ":" + item.id);
      if (item.kind === "relationship" && (resource.content_type_key !== item.content_type ||
          (publicDestination && resource.status !== "published"))) {
        throw new InvalidFields(item.path, "expected an eligible entry of type " + item.content_type);
      }
    }

    const changed = !isDeepStrictEqual(meta.custom_fields, checked.values);
    const result = {
      applied: false, changed, entry_id: entryId, version, values: checked.values, references: checked.references,
    };
    if (!apply || !changed) return result;
    const written = await cms("/v1/entries/" + entryId + "/compose", {
      method: "PATCH", signal,
      body: { expected_updated_at: version, entry: { meta: { ...meta, custom_fields: checked.values } }, revision_note: "custom_fields.update" },
    });
    return { ...result, applied: true, version: written.entry.updated_at, revision_id: written.revision.id };
  };
}
