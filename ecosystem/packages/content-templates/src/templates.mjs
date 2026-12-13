export const schema = "kujo.cms.content-template/v1";
const slug = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const inputKey = /^[a-z][a-z0-9_]{0,47}$/u;
const metadataKey = /^[a-z][a-z0-9_]{0,63}$/u;
const token = /\{\{([a-z][a-z0-9_]{0,47})\}\}/gu;
const blocked = new Set(["constructor", "prototype", "template", "blocks"]);

export class InvalidTemplate extends Error {}

function fail(path, problem) { throw new InvalidTemplate(path + ": " + problem); }

function record(value, path, keys) {
  if (!value || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) fail(path, "expected an object");
  for (const key of Object.keys(value)) if (!keys.has(key)) fail(path, "unsupported key " + key.slice(0, 64));
}

function text(value, path, max, min = 1) {
  if (typeof value !== "string" || value.trim().length < min || value.length > max || /\u0000/u.test(value)) {
    fail(path, "text is outside supported bounds");
  }
  return value;
}

const fields = new Set(["schema", "key", "version", "name", "content_type", "inputs", "title", "excerpt", "sections", "field_defaults"]);
const inputFields = new Set(["type", "default", "choices", "min", "max"]);
const sectionFields = new Set(["title", "text", "heading_level", "when"]);
const conditionFields = new Set(["input", "equals"]);
const settingTypes = new Set(["text", "integer", "boolean", "select", "date"]);

function valueFor(input, value, path) {
  switch (input.type) {
    case "text": return text(value, path, input.max ?? 512, input.min ?? 1);
    case "integer":
      if (Number.isSafeInteger(value) && value >= (input.min ?? Number.MIN_SAFE_INTEGER) &&
          value <= (input.max ?? Number.MAX_SAFE_INTEGER)) return value;
      break;
    case "date":
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) && !value.startsWith("0000")) {
        const date = new Date(value + "T00:00:00Z");
        if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return value;
      }
      break;
    case "boolean":
      if (typeof value === "boolean") return value;
      break;
    case "select":
      if (input.choices.includes(value)) return value;
      break;
  }
  fail(path, "expected a value matching the " + input.type + " input");
}

function parseInputs(inputs) {
  const keys = Object.keys(inputs ?? {});
  record(inputs, "inputs", new Set(keys));
  if (keys.length > 16) fail("inputs", "too many input definitions");

  for (const [key, input] of Object.entries(inputs)) {
    const path = "inputs." + key;
    if (!inputKey.test(key) || blocked.has(key)) fail(path, "invalid input name");
    record(input, path, inputFields);
    if (!settingTypes.has(input.type)) fail(path, "unsupported input type");
    if (input.type === "select") {
      if (!Array.isArray(input.choices) || !input.choices.length || input.choices.length > 30 ||
          new Set(input.choices).size !== input.choices.length) fail(path, "expected 1 to 30 distinct choices");
      for (const choice of input.choices) text(choice, path + ".choices", 128);
    } else if (Object.hasOwn(input, "choices")) fail(path, "choices require a select input");
    if (Object.hasOwn(input, "min") || Object.hasOwn(input, "max")) {
      if (!["text", "integer"].includes(input.type)) fail(path, "bounds require a text or integer input");
      const low = input.type === "text" ? 0 : Number.MIN_SAFE_INTEGER;
      const high = input.type === "text" ? 512 : Number.MAX_SAFE_INTEGER;
      const min = Object.hasOwn(input, "min") ? input.min : input.type === "text" ? 1 : low;
      const max = Object.hasOwn(input, "max") ? input.max : high;
      if (![min, max].every(value => Number.isSafeInteger(value) && value >= low && value <= high) || min > max) {
        fail(path, "expected ordered input bounds");
      }
    }
    if (Object.hasOwn(input, "default")) valueFor(input, input.default, path + ".default");
  }
  return keys;
}

function substitutions(value, path, values, preserveType = false) {
  if (typeof value !== "string") return value;
  const matches = [...value.matchAll(token)];
  if (/[{}]{2}/u.test(value.replace(token, ""))) fail(path, "malformed input placeholder");
  for (const [, key] of matches) if (!values.has(key)) fail(path, "undefined input " + key);
  if (preserveType && matches.length === 1 && matches[0][0] === value) return values.get(matches[0][1]);
  return value.replace(token, (_match, key) => String(values.get(key)));
}

function projectMetadata(value, path, variables, depth = 0, budget = { remaining: 512 }) {
  if (depth > 4 || --budget.remaining < 0) fail(path, "field defaults exceed the nesting or size limit");
  if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const rendered = substitutions(text(value, path, 2048, 0), path, variables, true);
    return typeof rendered === "string" ? text(rendered, path, 2048, 0) : rendered;
  }
  if (Array.isArray(value)) {
    if (value.length > 40) fail(path, "too many list defaults");
    return value.map((item, index) => projectMetadata(item, path + "[" + index + "]", variables, depth + 1, budget));
  }
  const keys = Object.keys(value ?? {});
  record(value, path, new Set(keys));
  if (keys.length > 40) fail(path, "too many default fields");
  return Object.fromEntries(keys.sort().map((key) => {
    if (!metadataKey.test(key) || blocked.has(key)) fail(path, "invalid default field key");
    return [key, projectMetadata(value[key], path + "." + key, variables, depth + 1, budget)];
  }));
}

function quoteMarkdown(value) {
  return value.replace(/[\\`*_{}\[\]()#+.!<>|~-]/gu, "\\$&");
}

export function inspectTemplate(raw) {
  record(raw, "template", fields);
  if (raw.schema !== schema || typeof raw.key !== "string" || !slug.test(raw.key) ||
      typeof raw.version !== "string" || !/^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})$/u.test(raw.version) ||
      typeof raw.content_type !== "string" || !slug.test(raw.content_type)) fail("template", "invalid identity or content type");
  text(raw.name, "template.name", 160);
  const keys = parseInputs(raw.inputs);
  const inputs = keys.map(key => ({
    key, ...raw.inputs[key], required: !Object.hasOwn(raw.inputs[key], "default"),
  }));
  return { key: raw.key, name: raw.name, version: raw.version, content_type: raw.content_type, inputs };
}

export function prepareTemplate(raw, variables, entrySlug) {
  const info = inspectTemplate(raw);
  if (typeof entrySlug !== "string" || !slug.test(entrySlug) || /--|__/u.test(entrySlug)) fail("slug", "expected a CMS slug");
  const keys = info.inputs.map(input => input.key);
  record(variables, "variables", new Set(keys));
  const values = new Map(keys.map((key) => [key, valueFor(raw.inputs[key],
    Object.hasOwn(variables, key) ? variables[key] : raw.inputs[key].default, "variables." + key)]));
  const renderText = (value, path, max, min = 1) => text(
    substitutions(text(value, path, max, min), path, values), path, max, min,
  );

  const title = renderText(raw.title, "template.title", 220, 2);
  const excerpt = renderText(raw.excerpt ?? "", "template.excerpt", 500, 0);
  if (!Array.isArray(raw.sections) || !raw.sections.length || raw.sections.length > 20) fail("template.sections", "expected 1 to 20 sections");
  const sections = Array.from(raw.sections).flatMap((section, index) => {
    const path = "template.sections[" + index + "]";
    record(section, path, sectionFields);
    const level = Object.hasOwn(section, "heading_level") ? section.heading_level : 2;
    if (![2, 3, 4, 5, 6].includes(level)) fail(path + ".heading_level", "expected a level from 2 through 6");
    let included = true;
    if (Object.hasOwn(section, "when")) {
      record(section.when, path + ".when", conditionFields);
      const { input, equals } = section.when;
      if (typeof input !== "string" || !values.has(input)) fail(path + ".when.input", "choose a declared input");
      included = values.get(input) === valueFor(raw.inputs[input], equals, path + ".when.equals");
    }
    const rendered = { level, title: renderText(section.title, path + ".title", 160), text: renderText(section.text, path + ".text", 4000) };
    return included ? [rendered] : [];
  });

  if (!sections.length) fail("template.sections", "at least one section must be included");
  record(raw.field_defaults ?? {}, "template.field_defaults", new Set(Object.keys(raw.field_defaults ?? {})));
  const defaults = projectMetadata(raw.field_defaults ?? {}, "template.field_defaults", values);
  const blocks = sections.flatMap((section) => [{ type: "heading", level: section.level, text: section.title }, { type: "text", text: section.text }]);
  const entry = {
    content_type_key: raw.content_type,
    title, excerpt, slug: entrySlug, status: "draft",
    body: sections.map((section) => "#".repeat(section.level) + " " + quoteMarkdown(section.title) + "\n\n" + quoteMarkdown(section.text)).join("\n\n"),
    meta: { ...defaults, template: { key: raw.key, version: raw.version }, blocks: { schema: "kujo.cms.blocks/v1", blocks } },
  };
  if (new TextEncoder().encode(JSON.stringify(entry)).byteLength > 60 * 1024) fail("template", "prepared entry exceeds 60 KiB");
  return entry;
}
