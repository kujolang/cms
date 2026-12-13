const id = /^[a-z][a-z0-9_-]{1,63}$/u;
const slug = /^[a-z0-9][a-z0-9_-]{1,127}$/u;
const fieldKinds = new Set(["integer", "text", "boolean"]);
const forbidden = new Set(["constructor", "prototype", "__proto__"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, max, min = 1) => typeof value === "string" && value.length >= min &&
  value.length <= max && value.trim() === value && !value.includes("\0");
const fail = message => { throw new TypeError(message); };

function excerpt(value, maximum) {
  const end = value.charCodeAt(maximum - 1);
  const next = value.charCodeAt(maximum);
  const splitsPair = end >= 0xd800 && end <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return value.slice(0, splitsPair ? maximum - 1 : maximum);
}

export function directoryModel(configuration) {
  if (!record(configuration) || Object.keys(configuration).some(key => !["type", "label", "singular_label", "fields"].includes(key)) ||
      typeof configuration.type !== "string" || !id.test(configuration.type) || forbidden.has(configuration.type) ||
      !text(configuration.label, 100, 2) || !text(configuration.singular_label, 100, 2) || !record(configuration.fields)) {
    fail("Invalid directory configuration");
  }
  const descriptors = Object.entries(configuration.fields);
  if (descriptors.length < 1 || descriptors.length > 20) fail("Configure 1 to 20 directory fields");
  const fields = Object.fromEntries(descriptors.map(([key, input]) => {
    if (!id.test(key) || forbidden.has(key) || !record(input) || !fieldKinds.has(input.type) ||
        !text(input.label, 100, 2) || Object.keys(input).some(name => !["type","label","min","max"].includes(name))) {
      fail("Invalid directory field");
    }
    const descriptor = { type: input.type === "integer" ? "number" : input.type, label: input.label, required: true };
    if (input.type === "integer") {
      if (!Number.isSafeInteger(input.min) || !Number.isSafeInteger(input.max) || input.min > input.max) fail("Invalid integer bounds");
      descriptor.min = input.min;
      descriptor.max = input.max;
    } else if (input.min !== undefined || input.max !== undefined) {
      fail("Only integer fields support bounds");
    } else if (input.type === "text") {
      descriptor.min = 1;
      descriptor.max = 200;
    }
    return [key, descriptor];
  }));
  return {
    type_key: configuration.type, label: configuration.label, singular_label: configuration.singular_label,
    supports: { custom_fields: { schema: "kujo.cms.custom-fields/v1", fields } },
  };
}

function entryFields(value, model) {
  if (!record(value)) fail("Listing fields must be an object");
  const definitions = model.supports.custom_fields.fields;
  if (Object.keys(value).some(key => !Object.hasOwn(definitions, key))) fail("Unknown directory field");
  for (const [key, definition] of Object.entries(definitions)) {
    const input = value[key];
    if ((definition.type === "number" && (!Number.isSafeInteger(input) || input < definition.min || input > definition.max)) ||
        (definition.type === "text" && !text(input, definition.max, definition.min)) ||
        (definition.type === "boolean" && typeof input !== "boolean")) fail(`Invalid directory value: ${key}`);
  }
  return value;
}

export function draftListing(configuration, entry) {
  const model = directoryModel(configuration);
  if (!record(entry) || Object.keys(entry).some(key => !["title","slug","description","fields","term_ids"].includes(key)) ||
      !text(entry.title, 160, 2) || typeof entry.slug !== "string" || !slug.test(entry.slug) || !text(entry.description, 5000)) {
    fail("Invalid listing submission");
  }
  const termIds = entry.term_ids ?? [];
  if (!Array.isArray(termIds) || termIds.length > 20 || new Set(termIds).size !== termIds.length ||
      Array.from(termIds).some(value => !Number.isSafeInteger(value) || value < 1)) fail("Invalid listing terms");
  const values = entryFields(entry.fields, model);
  return {
    content_type_key: model.type_key, title: entry.title, slug: entry.slug,
    body: entry.description, excerpt: excerpt(entry.description, 220), status: "draft",
    term_ids: termIds, meta: { custom_fields: values },
  };
}

function listingRow(row, model) {
  if (row?.status !== "published" || row.content_type_key !== model.type_key ||
      typeof row.slug !== "string" || !slug.test(row.slug) || !text(row.title, 200)) return null;
  let fields;
  try { fields = entryFields(JSON.parse(row.meta_json).custom_fields, model); }
  catch { return null; }
  const terms = Array.isArray(row.terms) ? row.terms.filter(item => Number.isSafeInteger(item?.id)).map(item => ({ id: item.id, name: String(item.name).slice(0, 200) })) : [];
  return { slug: row.slug, title: row.title, excerpt: typeof row.excerpt === "string" ? excerpt(row.excerpt, 500) : "", fields, terms };
}

const searchText = value => value.normalize("NFKD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").normalize("NFKC").toLowerCase();

export function searchListings(entries, configuration, {
  query = "", term = null, field = null, value = null, offset = 0, limit = 20, sort = "input",
  terms = [], filters = {}, ranges = {}, sort_field = null, descending = false,
} = {}) {
  const model = directoryModel(configuration);
  const definitions = model.supports.custom_fields.fields;
  if (!Array.isArray(entries) || entries.length > 300 || !text(query, 100, 0) ||
      (term !== null && (!Number.isSafeInteger(term) || term < 1)) ||
      (field !== null && !Object.hasOwn(model.supports.custom_fields.fields, field)) ||
      (field === null && value !== null) || (field !== null && !["number", "string", "boolean"].includes(typeof value)) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 300 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !["input", "title", "field"].includes(sort) ||
      !Array.isArray(terms) || terms.length > 10 || Array.from(terms).some(name => !Number.isSafeInteger(name) || name < 1) ||
      !record(filters) || Object.keys(filters).length > 10 || !record(ranges) || Object.keys(ranges).length > 10 ||
      typeof descending !== "boolean" || (sort === "field" ? !Object.hasOwn(definitions,sort_field) || definitions[sort_field].type !== "number"
        : sort_field !== null || descending)) fail("Invalid directory search query");
  const exact = Object.entries(filters);
  const bounds = Object.entries(ranges);
  if (exact.some(([name, expected]) => !Object.hasOwn(definitions,name) || ({
    number: Number.isSafeInteger, boolean: input => typeof input === "boolean", text: input => text(input, 200),
  })[definitions[name].type](expected) === false) ||
    bounds.some(([name, bound]) => !Object.hasOwn(definitions,name) || definitions[name].type !== "number" || !record(bound) ||
      !Object.keys(bound).length || Object.keys(bound).some(key => !["min","max"].includes(key) || !Number.isSafeInteger(bound[key])) ||
      (bound.min !== undefined && bound.max !== undefined && bound.min > bound.max))) fail("Invalid directory facets");
  const words = searchText(query).split(/\s+/u).filter(Boolean);
  const result = entries.map(row => listingRow(row, model)).filter(Boolean).filter(item => {
    const label = searchText([item.title, item.excerpt, ...Object.values(item.fields)].join(" "));
    const taxonomy = new Set(item.terms.map(group => group.id));
    return words.every(word => label.includes(word)) &&
      (term === null || taxonomy.has(term)) && terms.every(id => taxonomy.has(id)) &&
      (field === null || item.fields[field] === value) && exact.every(([name, expected]) => item.fields[name] === expected) &&
      bounds.every(([name, bound]) => (bound.min === undefined || item.fields[name] >= bound.min) &&
        (bound.max === undefined || item.fields[name] <= bound.max));
  });
  if (sort === "title") result.sort((left, right) => left.title.localeCompare(right.title, "en", { sensitivity: "base" }) ||
    left.slug.localeCompare(right.slug, "en"));
  if (sort === "field") result.sort((left,right) => (left.fields[sort_field] - right.fields[sort_field]) * (descending ? -1 : 1) ||
    left.slug.localeCompare(right.slug,"en"));
  return { items: result.slice(offset, offset + limit), total: result.length,
    next_offset: offset + limit < result.length ? offset + limit : null };
}
