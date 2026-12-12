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
      Array.from(input.taxonomies).some(value => typeof value !== "string" || !slug.test(value)) ||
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
  let value;
  try { value = typeof document === "string" ? JSON.parse(document) : document; }
  catch { throw new ModelError(409, "CMS model payload is not valid JSON"); }
  if (!isObject(value)) throw new ModelError(409, "CMS model payload has an unsupported format");
  return value;
}

export function exportModel(row) {
  const supports = parseJson(row.supports_json, {});
  for (const [key, schema] of [["custom_fields", schemaId], ["content_models", "kujo.cms.content-model/v1"]]) {
    const existing = supports[key];
    if (existing?.schema !== undefined && existing.schema !== schema) throw new ModelError(409, "Saved " + key + " schema requires a version-aware editor");
  }
  return parseModel({ schema: "kujo.cms.content-model/v1", type_key: row.type_key,
    label: row.label, singular_label: row.singular_label, description: row.description ?? "",
    taxonomies: supports.content_models?.taxonomies ?? [], fields: supports.custom_fields?.fields ?? {},
  });
}

function fieldDiff(before, after) {
  const added = Object.keys(after).filter(key => !Object.hasOwn(before, key)).sort();
  const removed = Object.keys(before).filter(key => !Object.hasOwn(after, key)).sort();
  const modified = Object.keys(after).filter(key => Object.hasOwn(before, key) && stable(before[key]) !== stable(after[key])).sort();
  return { added, removed, modified };
}

function entryStatus(entry) {
  return entry.status === "published" || entry.status === "draft" ? entry.status : "other";
}

export function createModelEditor(cms) {
  async function all(path, limit = 500) {
    const result = [];
    const seen = new Set();
    let total;
    for (let offset = 0; offset < limit; offset += 50) {
      const separator = path.includes("?") ? "&" : "?";
      const page = await cms(path + separator + "limit=50&offset=" + offset);
      if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0 || page.total > limit) {
        throw new ModelError(409, "This model requires a larger migration review");
      }
      total ??= page.total;
      if (page.total !== total || page.items.length !== Math.min(50, Math.max(0, total - offset))) {
        throw new ModelError(409, "CMS results changed during review; preview again");
      }
      for (const row of page.items) {
        const identity = row.id ?? row.type_key ?? row.taxonomy_key;
        if (identity === undefined || seen.has(identity)) throw new ModelError(409, "CMS results changed during review; preview again");
        seen.add(identity);
      }
      result.push(...page.items);
      if (result.length === total) return result;
    }
    return result;
  }

  const modelRows = () => all("/v1/content-types");
  const taxonomyRows = () => all("/v1/taxonomies");
  const editable = rows => rows.filter(item => !item.is_system).map(exportModel);

  async function preview(model) {
    const [types, taxonomies] = await Promise.all([modelRows(), taxonomyRows()]);
    const current = types.find(item => item.type_key === model.type_key);
    if (current?.is_system) throw new ModelError(409, "Use a custom model key");
    const supports = current ? parseJson(current.supports_json, {}) : {};
    const prior = current ? exportModel(current) : null;
    const conflicts = model.taxonomies.filter(key => !taxonomies.some(item => item.taxonomy_key === key))
      .map(key => ({ taxonomy: key, reason: "Taxonomy does not exist" }));
    const changed = !prior || stable(prior) !== stable(model);
    const added = model.taxonomies.filter(key => !prior?.taxonomies.includes(key));
    const removed = (prior?.taxonomies ?? []).filter(key => !model.taxonomies.includes(key));
    const taxonomyChanges = { added, removed: [], linked_by_status: {} };
    const fieldChanges = fieldDiff(prior?.fields ?? {}, model.fields);
    const checkedStatuses = { published: 0, draft: 0, other: 0 };
    let entries = [];
    if (current && changed) {
      entries = await all("/v1/entries?content_type=" + model.type_key +
        "&include=terms&fields=id,status,meta_json,updated_at&sort_by=id&sort_dir=asc");
      for (const key of removed) {
        const taxonomy = taxonomies.find(item => item.taxonomy_key === key);
        const terms = taxonomy ? await all(`/v1/taxonomies/${taxonomy.id}/terms`) : [];
        const ids = new Set(terms.map(term => term.id));
        const linked = entries.filter(entry => entry.terms?.some(term => ids.has(term.id)));
        taxonomyChanges.removed.push({ key, linked_entries: linked.length });
        const byStatus = { published: 0, draft: 0, other: 0 };
        for (const entry of linked) byStatus[entryStatus(entry)]++;
        taxonomyChanges.linked_by_status[key] = byStatus;
      }
      const validate = Object.keys(model.fields).length ? compileDefinition({ schema: schemaId, fields: model.fields }) : null;
      for (const entry of entries) {
        const status = entryStatus(entry);
        checkedStatuses[status]++;
        try {
          const values = parseJson(entry.meta_json, {}).custom_fields ?? {};
          if (!isObject(values)) throw new InvalidFields("values", "expected an object");
          if (validate) validate(values);
          else if (Object.keys(values).length) throw new InvalidFields("fields", "existing values need migration");
        } catch (error) {
          conflicts.push({ entry_id: entry.id, status, ...(error instanceof InvalidFields && { path: error.path }),
            reason: error instanceof InvalidFields ? error.message : "Existing metadata cannot be validated" });
        }
      }
    }
    const desired = { ...supports, content_models: { schema: model.schema, taxonomies: model.taxonomies } };
    if (Object.keys(model.fields).length) desired.custom_fields = { schema: schemaId, fields: model.fields };
    else delete desired.custom_fields;
    const audit = { action: current ? "update" : "create", changed, checked: entries.length, checkedStatuses,
      conflicts, model, taxonomyChanges, fieldChanges, token: etag({ model, current, entries, conflicts, taxonomyChanges }) };
    const payload = { type_key: model.type_key, label: model.label, singular_label: model.singular_label,
      description: model.description, supports: desired };
    return { current, audit, payload };
  }

  return {
    async list() { return editable(await modelRows()); },
    async workspace() {
      const [models, taxonomies] = await Promise.all([modelRows(), taxonomyRows()]);
      return { models: editable(models), taxonomies: taxonomies.map(({ taxonomy_key, label }) => ({ key: taxonomy_key, label })) };
    },
    async previewRename(input) {
      const { type_key, from, to } = input ?? {};
      if (!isObject(input) || Object.keys(input).length !== 3 || typeof type_key !== "string" || !slug.test(type_key) ||
          ![from, to].every(value => typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/u.test(value)) || from === to) {
        throw new ModelError(400, "Choose a saved model and two distinct field keys");
      }
      const current = (await modelRows()).find(item => item.type_key === type_key && !item.is_system);
      if (!Number.isSafeInteger(current?.id) || current.id <= 0) throw new ModelError(404, "The saved model was not found");
      const result = await cms("/v1/content-types/" + current.id + "/field-migration", { method: "POST", payload: { from, to } });
      if (result.applied !== false || !Number.isSafeInteger(result.checked) || !Number.isSafeInteger(result.affected)) {
        throw new ModelError(503, "CMS did not return a migration preview");
      }
      return { from: result.from, to: result.to, checked: result.checked, affected: result.affected };
    },
    sample(input) {
      if (!isObject(input) || Object.keys(input).length !== 2 || !isObject(input.values)) {
        throw new ModelError(400, "Supply a model and example field values");
      }
      const model = parseModel(input.model);
      try {
        if (Object.keys(model.fields).length) {
          const validate = compileDefinition({ schema: schemaId, fields: model.fields });
          return { valid: true, ...validate(input.values) };
        }
        if (Object.keys(input.values).length) throw new InvalidFields("values", "no custom fields are defined");
        return { valid: true, values: {}, references: [] };
      } catch (error) {
        if (!(error instanceof InvalidFields)) throw error;
        return { valid: false, path: error.path, error: error.message };
      }
    },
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
