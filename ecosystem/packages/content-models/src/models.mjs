import { createHash } from "node:crypto";
import { compileDefinition, InvalidFields, isObject, schemaId } from "./fields.mjs";

export class ModelError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const slug = /^[a-z][a-z0-9_-]{1,63}$/u;
const stable = value => JSON.stringify(value, (_, next) =>
  isObject(next) ? Object.fromEntries(Object.keys(next).sort().map(key => [key, next[key]])) : next);
const etag = value => createHash("sha256").update(stable(value)).digest("hex");

function text(value, min, max) {
  if (typeof value !== "string" || value.length < min || value.length > max ||
      value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) throw new ModelError(400, "Invalid model label or description");
  return value;
}

export function parseModel(input) {
  const allowed = ["schema", "type_key", "label", "singular_label", "description", "taxonomies", "fields"];
  if (!isObject(input) || Object.keys(input).some(key => !allowed.includes(key)) ||
      input.schema !== "kujo.cms.content-model/v1" || typeof input.type_key !== "string" || !slug.test(input.type_key) ||
      !Array.isArray(input.taxonomies) || input.taxonomies.length > 30 ||
      input.taxonomies.some(value => typeof value !== "string" || !slug.test(value)) ||
      new Set(input.taxonomies).size !== input.taxonomies.length || !isObject(input.fields)) {
    throw new ModelError(400, "Invalid portable content model");
  }
  if (Object.keys(input.fields).length) {
    try { compileDefinition({ schema: schemaId, fields: input.fields }); }
    catch (error) { throw new ModelError(400, error.message); }
  }
  return {
    schema: input.schema, type_key: input.type_key, label: text(input.label, 2, 120),
    singular_label: text(input.singular_label, 2, 120), description: text(input.description, 0, 600),
    taxonomies: [...input.taxonomies].sort(), fields: input.fields,
  };
}

function parseJson(document, fallback) {
  if (document == null || document === "") return fallback;
  const value = typeof document === "string" ? JSON.parse(document) : document;
  if (!isObject(value)) throw new ModelError(409, "CMS model payload has an unsupported format");
  return value;
}

export function exportModel(row) {
  const supports = parseJson(row.supports_json, {});
  return parseModel({ schema: "kujo.cms.content-model/v1", type_key: row.type_key,
    label: row.label, singular_label: row.singular_label, description: row.description ?? "",
    taxonomies: supports.content_models?.taxonomies ?? [], fields: supports.custom_fields?.fields ?? {},
  });
}

export function createModelEditor(cms) {
  async function all(path, limit = 500) {
    const result = [];
    for (let offset = 0; offset < limit; offset += 50) {
      const separator = path.includes("?") ? "&" : "?";
      const page = await cms(path + separator + "limit=50&offset=" + offset);
      if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total > limit ||
          page.items.length > 50) throw new ModelError(409, "This model requires a larger migration review");
      result.push(...page.items);
      if (result.length >= page.total || !page.items.length) return result;
    }
    return result;
  }

  async function preview(model) {
    const [types, taxonomies] = await Promise.all([all("/v1/content-types"), all("/v1/taxonomies")]);
    const current = types.find(item => item.type_key === model.type_key);
    if (current?.is_system) throw new ModelError(409, "Use a custom model key");
    const supports = current ? parseJson(current.supports_json, {}) : {};
    const prior = current ? exportModel(current) : null;
    const conflicts = model.taxonomies.filter(key => !taxonomies.some(item => item.taxonomy_key === key))
      .map(key => ({ taxonomy: key, reason: "Taxonomy does not exist" }));
    const changed = !prior || stable(prior) !== stable(model);
    let checked = 0;
    if (current && changed) {
      const entries = await all("/v1/entries?content_type=" + model.type_key + "&fields=id,meta_json,updated_at");
      checked = entries.length;
      const validate = Object.keys(model.fields).length ? compileDefinition({ schema: schemaId, fields: model.fields }) : null;
      for (const entry of entries) {
        try {
          const values = parseJson(entry.meta_json, {}).custom_fields ?? {};
          if (validate) validate(values);
          else if (Object.keys(values).length) throw new InvalidFields("fields", "existing values need migration");
        } catch (error) {
          conflicts.push({ entry_id: entry.id, reason: error instanceof InvalidFields ? error.message : "Existing metadata cannot be validated" });
        }
      }
    }
    const desired = { ...supports, content_models: { schema: model.schema, taxonomies: model.taxonomies } };
    if (Object.keys(model.fields).length) desired.custom_fields = { schema: schemaId, fields: model.fields };
    else delete desired.custom_fields;
    const audit = { action: current ? "update" : "create", changed, checked, conflicts, model,
      token: etag({ model, current, checked, conflicts }) };
    const payload = { type_key: model.type_key, label: model.label, singular_label: model.singular_label,
      description: model.description, supports: desired };
    return { current, audit, payload };
  }

  return {
    async list() { return (await all("/v1/content-types")).filter(item => !item.is_system).map(exportModel); },
    async preview(input) { return (await preview(parseModel(input))).audit; },
    async apply(input, token) {
      if (typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token)) throw new ModelError(400, "Preview this model before applying it");
      const result = await preview(parseModel(input));
      if (result.audit.token !== token || result.audit.conflicts.length) {
        throw new ModelError(409, "The model preview changed or reported conflicts");
      }
      if (!result.audit.changed) return { applied: false, mode: "unchanged", model: result.audit.model };
      const row = result.current
        ? await cms("/v1/content-types/" + result.current.id, { method: "PATCH", payload: result.payload })
        : await cms("/v1/content-types", { method: "POST", payload: result.payload, replay: token });
      return { applied: true, mode: result.audit.action, model: exportModel(row) };
    },
  };
}
