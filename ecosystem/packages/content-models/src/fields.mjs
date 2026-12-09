export const schemaId = "kujo.cms.custom-fields/v1";
const keyPattern = /^[a-z][a-z0-9_-]{0,63}$/u;
const forbiddenKeys = new Set(["constructor", "prototype"]);
const fieldTypes = new Map([
  ["text", ["min", "max"]],
  ["number", ["min", "max"]],
  ["boolean", []],
  ["date", []],
  ["select", ["choices"]],
  ["multi_select", ["choices", "min", "max"]],
  ["media", []],
  ["relationship", ["content_type"]],
  ["group", ["fields"]],
  ["repeater", ["fields", "min", "max"]],
]);
const own = Object.hasOwn;

export class InvalidFields extends Error {
  constructor(path, message) {
    super(path + ": " + message);
    this.path = path;
  }
}

function fail(path, message) { throw new InvalidFields(path, message); }

export function isObject(value) {
  return value !== null && typeof value === "object" &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function requireObject(value, path, keys) {
  if (!isObject(value)) fail(path, "expected an object");
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(path + "." + key, "unknown field");
}

function boundedInteger(value, path, minimum = 1, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) fail(path, "invalid integer");
  return value;
}

function boundedText(value, path, minimum, maximum) {
  if (typeof value !== "string" || value.length < minimum || value.length > maximum || /[\u0000]/u.test(value)) {
    fail(path, "expected text within the configured length");
  }
  return value;
}

function dateOnly(value, path) {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(value) || value.startsWith("0000")) {
    fail(path, "expected a calendar date in YYYY-MM-DD format");
  }
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    fail(path, "expected a valid calendar date");
  }
  return value;
}

function validKey(value) { return typeof value === "string" && keyPattern.test(value) && !forbiddenKeys.has(value); }

function compileFields(fields, path, depth, budget) {
  if (!isObject(fields) || Object.keys(fields).length > 32 || Object.keys(fields).length === 0) {
    fail(path, "expected 1 to 32 field definitions");
  }
  if (depth > 4) fail(path, "field groups may be nested four levels");
  const compiled = new Map();
  for (const [key, descriptor] of Object.entries(fields)) {
    const fieldPath = path + "." + key;
    if (!validKey(key)) fail(fieldPath, "invalid field key");
    if (--budget.remaining < 0) fail(fieldPath, "definition exceeds 128 fields");
    if (!isObject(descriptor) || !fieldTypes.has(descriptor.type)) fail(fieldPath, "unknown field type");
    const { type } = descriptor;
    requireObject(descriptor, fieldPath, ["type", "required", "label", ...fieldTypes.get(type)]);
    if (own(descriptor, "label")) boundedText(descriptor.label, fieldPath + ".label", 1, 160);
    if (own(descriptor, "required") && typeof descriptor.required !== "boolean") {
      fail(fieldPath + ".required", "expected a boolean");
    }

    const rule = { type, required: descriptor.required === true };
    if (type === "text" || type === "multi_select" || type === "repeater") {
      const maximum = type === "text" ? 8192 : 50;
      rule.min = boundedInteger(descriptor.min ?? 0, fieldPath + ".min", 0, maximum);
      rule.max = boundedInteger(descriptor.max ?? maximum, fieldPath + ".max", rule.min, maximum);
    }
    if (type === "number") {
      rule.min = descriptor.min ?? -Number.MAX_VALUE;
      rule.max = descriptor.max ?? Number.MAX_VALUE;
      if (!Number.isFinite(rule.min) || !Number.isFinite(rule.max) || rule.min > rule.max) {
        fail(fieldPath, "expected finite ordered numeric bounds");
      }
    }
    if (type === "select" || type === "multi_select") {
      if (!Array.isArray(descriptor.choices) || !descriptor.choices.length || descriptor.choices.length > 50) {
        fail(fieldPath + ".choices", "expected 1 to 50 choices");
      }
      const choices = descriptor.choices.map((value) => boundedText(value, fieldPath + ".choices", 1, 128));
      rule.choices = new Set(choices);
      if (rule.choices.size !== choices.length) fail(fieldPath + ".choices", "choices must be unique");
    }
    if (type === "group" || type === "repeater") {
      rule.fields = compileFields(descriptor.fields, fieldPath + ".fields", depth + 1, budget);
    }
    if (type === "relationship") {
      if (!validKey(descriptor.content_type)) fail(fieldPath + ".content_type", "expected a CMS content type");
      rule.contentType = descriptor.content_type;
    }
    compiled.set(key, rule);
  }
  return compiled;
}

function useValue(rule, value, path, context) {
  if (--context.remaining < 0) fail(path, "value document exceeds 2,000 items");
  switch (rule.type) {
    case "text": return boundedText(value, path, rule.min, rule.max);
    case "number":
      if (!Number.isFinite(value) || value < rule.min || value > rule.max) fail(path, "expected a number within the configured bounds");
      return value;
    case "boolean":
      if (typeof value !== "boolean") fail(path, "expected a boolean");
      return value;
    case "date": return dateOnly(value, path);
    case "select":
      if (!rule.choices.has(value)) fail(path, "expected a configured choice");
      return value;
    case "multi_select": {
      if (!Array.isArray(value) || value.length < rule.min || value.length > rule.max ||
          value.some((item) => !rule.choices.has(item)) || new Set(value).size !== value.length) {
        fail(path, "expected a bounded list of distinct configured choices");
      }
      return [...value];
    }
    case "media":
    case "relationship": {
      const id = boundedInteger(value, path);
      context.references.push({ id, path, kind: rule.type, ...(rule.contentType ? { content_type: rule.contentType } : {}) });
      if (context.references.length > 50) fail(path, "at most 50 references are supported");
      return id;
    }
    case "group": return useFields(rule.fields, value, path, context);
    case "repeater":
      if (!Array.isArray(value) || value.length < rule.min || value.length > rule.max) fail(path, "expected a bounded list of groups");
      return value.map((item, index) => useFields(rule.fields, item, path + "[" + index + "]", context));
    default: fail(path, "unsupported field");
  }
}

function useFields(fields, raw, path, context) {
  requireObject(raw, path, [...fields.keys()]);
  const values = {};
  for (const [key, rule] of fields) {
    const valuePath = path + "." + key;
    if (own(raw, key)) values[key] = useValue(rule, raw[key], valuePath, context);
    else if (rule.required) fail(valuePath, "required value is missing");
  }
  return values;
}

export function compileDefinition(definition) {
  requireObject(definition, "definition", ["schema", "fields"]);
  if (definition.schema !== schemaId) fail("definition.schema", "unsupported custom fields schema");
  const fields = compileFields(definition.fields, "definition.fields", 0, { remaining: 128 });
  return (raw) => {
    const context = { references: [], remaining: 2000 };
    const values = useFields(fields, raw, "values", context);
    if (new TextEncoder().encode(JSON.stringify(values)).byteLength > 65536) fail("values", "document exceeds 64 KiB");
    return { values, references: context.references };
  };
}

export function validateFields(definition, values) {
  return compileDefinition(definition)(values);
}
