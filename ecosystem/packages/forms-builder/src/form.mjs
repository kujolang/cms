export const fieldTypes = ["text", "email", "textarea", "select", "checkbox"];
export const formDesign = Object.freeze({
  palette: Object.freeze(["forest", "ink", "sand"]),
  density: Object.freeze(["compact", "comfortable"]),
  layout: Object.freeze(["stacked", "two_columns"]),
});
export const statusValues = ["new", "reviewed", "spam", "archived"];
export const keyPattern = /^[a-z][a-z0-9_-]{1,47}$/;

export class FormError extends Error {
  constructor(message, status = 400, field) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

function isObject(value) {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function assertShape(value, fields) {
  if (!isObject(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new FormError("The request contains unsupported fields.");
  }
}

function text(value, max, field) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new FormError(`${field} must contain between 1 and ${max} characters.`, 400, field);
  }
  return value.trim();
}

export function formDefinition(input) {
  assertShape(input, ["label", "published", "fields", "presentation"]);
  if (!Array.isArray(input.fields) || input.fields.length < 1 || input.fields.length > 24 ||
      typeof input.published !== "boolean") throw new FormError("Define 1–24 fields and a publication state.");
  const prior = new Map();
  const fields = Array.from(input.fields, (field) => {
    assertShape(field, ["key", "label", "type", "required", "options", "when"]);
    if (typeof field.key !== "string" || !keyPattern.test(field.key) || prior.has(field.key) ||
        !fieldTypes.includes(field.type) || typeof field.required !== "boolean") {
      throw new FormError("Fields require distinct keys, supported types and a required flag.");
    }
    const normalized = { key: field.key, label: text(field.label, 120, field.key), type: field.type, required: field.required };
    if (field.type === "select") {
      if (!Array.isArray(field.options) || field.options.length < 2 || field.options.length > 15) {
        throw new FormError("Select fields require 2–15 options.", 400, field.key);
      }
      normalized.options = Array.from(field.options, (option) => text(option, 80, field.key));
      if (new Set(normalized.options).size !== normalized.options.length) throw new FormError("Select options must be distinct.", 400, field.key);
    } else if (field.options !== undefined) throw new FormError("Options are supported on select fields.", 400, field.key);
    if (field.when !== undefined) {
      assertShape(field.when, ["field", "equals"]);
      const dependency = prior.get(field.when.field);
      if (!dependency || !(
        dependency.type === "select" && dependency.options.includes(field.when.equals) ||
        dependency.type === "checkbox" && typeof field.when.equals === "boolean"
      )) throw new FormError("A condition must match an earlier select option or checkbox state.", 400, field.key);
      normalized.when = { field: dependency.key, equals: field.when.equals };
    }
    prior.set(field.key, normalized);
    return normalized;
  });
  const definition = { label: text(input.label, 120, "label"), published: input.published, fields };
  if (input.presentation !== undefined) {
    assertShape(input.presentation, [...Object.keys(formDesign), "submit_label", "success_message"]);
    const presentation = {};
    for (const [key, value] of Object.entries(input.presentation)) {
      if (Object.hasOwn(formDesign, key)) {
        if (!formDesign[key].includes(value)) throw new FormError("Choose a supported form style.", 400, key);
        presentation[key] = value;
      } else {
        presentation[key] = text(value, key === "submit_label" ? 60 : 240, key);
      }
    }
    if (Object.keys(presentation).length) definition.presentation = presentation;
  }
  return definition;
}

export function isVisible(field, values) {
  return !field.when || Object.hasOwn(values, field.when.field) && values[field.when.field] === field.when.equals;
}

export function normalizedValues(definition, values) {
  assertShape(values, definition.fields.map((field) => field.key));
  const normalized = Object.create(null);
  for (const field of definition.fields) {
    const supplied = Object.hasOwn(values, field.key);
    if (!isVisible(field, normalized)) {
      if (supplied) throw new FormError("Remove values from hidden fields.", 422, field.key);
      continue;
    }
    const value = supplied ? values[field.key] : undefined;
    if (field.type === "checkbox") {
      if (supplied && typeof value !== "boolean" || field.required && value !== true) {
        throw new FormError(`Check ${field.label} to continue.`, 422, field.key);
      }
      normalized[field.key] = value === true;
      continue;
    }
    if (!supplied || value === "") {
      if (field.required) throw new FormError(`${field.label} is required.`, 422, field.key);
      continue;
    }
    let raw;
    try { raw = text(value, field.type === "textarea" ? 2000 : 250, field.key); }
    catch { throw new FormError(`Enter a valid value for ${field.label}.`, 422, field.key); }
    if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) ||
        field.type === "select" && !field.options.includes(raw)) {
      throw new FormError(`Enter a valid value for ${field.label}.`, 422, field.key);
    }
    normalized[field.key] = raw;
  }
  return normalized;
}
