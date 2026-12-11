import { compileDefinition, isObject, schemaId } from "./fields.mjs";

const byId = id => document.getElementById(id);
const form = byId("model");
const status = message => { byId("status").textContent = message; };
const schema = "kujo.cms.content-model/v1";
const modelKeys = ["type_key", "label", "singular_label", "description"];
const types = {
  text: "Text", number: "Number", boolean: "Boolean", date: "Date", select: "Single choice",
  multi_select: "Multiple choices", media: "Media", relationship: "Relationship", group: "Group", repeater: "Repeatable group",
};
let preview;
let models = [];
let taxonomies = [];
let assigned = new Set();
let generation = 0;

function editable(value, label, type = "text") {
  const element = document.createElement("label");
  const input = document.createElement(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") input.type = type;
  if (type === "checkbox") {
    input.checked = value === true;
    element.className = "check";
    element.append(input, label);
  } else {
    input.value = value ?? "";
    element.append(label, input);
  }
  return { element, input };
}

function button(text, action) {
  const item = document.createElement("button");
  item.type = "button";
  item.textContent = text;
  item.addEventListener("click", action);
  return item;
}

function readFields(container) {
  const fields = [...container.children].map(row => row.read());
  if (new Set(fields.map(([key]) => key)).size !== fields.length) throw new Error("Field keys must be unique in each group.");
  return Object.fromEntries(fields);
}

function optionsFor(type, descriptor, container, depth) {
  const read = [];
  const control = (name, label, kind) => {
    const item = editable(descriptor[name], label, kind);
    container.append(item.element);
    return item.input;
  };
  if (["text", "number", "multi_select", "repeater"].includes(type)) {
    const kind = type === "text" ? " length" : type === "number" ? " value" : " items";
    for (const [key, label] of [["min", "Minimum"], ["max", "Maximum"]]) {
      const input = control(key, label + kind, "number");
      input.step = type === "number" ? "any" : "1";
      read.push(() => input.value === "" ? {} : { [key]: input.valueAsNumber });
    }
  }
  if (type === "date") {
    for (const [key, label] of [["min", "Earliest date"], ["max", "Latest date"]]) {
      const input = control(key, label, "date");
      read.push(() => input.value === "" ? {} : { [key]: input.value });
    }
  }
  const toggles = { text: ["trim", "Trim surrounding whitespace"], number: ["integer", "Whole numbers only"],
    group: ["at_least_one", "Require at least one group field"] };
  if (Object.hasOwn(toggles, type)) {
    const [key, label] = toggles[type];
    const input = control(key, label, "checkbox");
    read.push(() => input.checked || Object.hasOwn(descriptor, key) ? { [key]: input.checked } : {});
  }
  if (type === "repeater") {
    const unique = control("unique_by", "Unique child field key");
    read.push(() => unique.value.trim() ? { unique_by: unique.value.trim() } : {});
  }
  if (type === "relationship") {
    const target = control("content_type", "Related content type key");
    target.required = true;
    read.push(() => ({ content_type: target.value.trim() }));
  }
  if (type === "select" || type === "multi_select") {
    const choices = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = "Allowed choices";
    const list = document.createElement("div");
    list.className = "field-list";
    const append = value => {
      const row = document.createElement("div");
      const input = editable(value, "Choice", "textarea");
      input.input.required = true;
      input.input.maxLength = 128;
      input.input.rows = 1;
      row.append(input.element, button("Remove choice", () => { row.remove(); invalidate(); }));
      list.append(row);
    };
    for (const value of descriptor.choices ?? []) append(value);
    choices.append(legend, list, button("Add choice", () => { append(""); invalidate(); }));
    container.append(choices);
    read.push(() => ({ choices: [...list.querySelectorAll("textarea")].map(input => input.value) }));
  }
  if (type === "group" || type === "repeater") {
    const nested = document.createElement("div");
    nested.className = "field-list";
    for (const [name, item] of Object.entries(descriptor.fields ?? {})) addField(nested, depth + 1, name, item);
    container.append(nested, button("Add nested field", () => { addField(nested, depth + 1); invalidate(); }));
    read.push(() => ({ fields: readFields(nested) }));
  }
  return () => Object.assign({}, ...read.map(get => get()));
}

function addField(parent, depth = 0, name = "", descriptor = {}) {
  const row = document.createElement("fieldset");
  const key = editable(name, "Field key");
  key.input.required = true;
  key.input.pattern = "[a-z][a-z0-9_\\-]{0,63}";
  const label = editable(descriptor.label, "Field label");
  label.input.maxLength = 160;
  const required = editable(descriptor.required, "Required", "checkbox");
  const type = document.createElement("select");
  const typeLabel = document.createElement("label");
  typeLabel.append("Field type", type);
  for (const [key, name] of Object.entries(types)) {
    if (depth < 4 || !["group", "repeater"].includes(key)) type.add(new Option(name, key));
  }
  type.value = descriptor.type ?? "text";
  const options = document.createElement("div");
  options.className = "field-options";
  let readOptions = optionsFor(type.value, descriptor, options, depth);
  type.addEventListener("change", () => {
    options.replaceChildren();
    readOptions = optionsFor(type.value, {}, options, depth);
    invalidate();
  });
  row.append(key.element, label.element, typeLabel, required.element, options,
    button("Remove field", () => { row.remove(); invalidate(); }));
  row.read = () => [key.input.value.trim(), {
    type: type.value, ...(label.input.value && { label: label.input.value }),
    ...(required.input.checked || Object.hasOwn(descriptor, "required") ? { required: required.input.checked } : {}),
    ...readOptions(),
  }];
  parent.append(row);
}

function renderTaxonomies() {
  const list = byId("taxonomies");
  const available = new Map(taxonomies.map(item => [item.key, item.label]));
  const keys = [...new Set([...available.keys(), ...assigned])];
  list.replaceChildren();
  for (const key of keys) {
    const choice = editable(assigned.has(key), available.has(key) ? available.get(key) + " (" + key + ")" : key + " (unavailable)", "checkbox");
    choice.input.value = key;
    choice.input.addEventListener("change", () => {
      if (choice.input.checked) assigned.add(key);
      else assigned.delete(key);
      invalidate();
    });
    list.append(choice.element);
  }
  if (keys.length === 0) list.textContent = "No taxonomies loaded.";
}

function setMigration(model) {
  const names = Object.keys(model?.fields ?? {});
  byId("migration").hidden = names.length === 0;
  byId("rename-from").replaceChildren(...names.map(name => new Option(name, name)));
  byId("rename-to").value = "";
  byId("migration-status").textContent = "";
}

function load(model) {
  for (const name of modelKeys) form.elements.namedItem(name).value = model?.[name] ?? "";
  assigned = new Set(model?.taxonomies ?? []);
  renderTaxonomies();
  const fields = byId("fields");
  fields.replaceChildren();
  for (const [key, descriptor] of Object.entries(model?.fields ?? {})) addField(fields, 0, key, descriptor);
  invalidate();
}

function definition() {
  const input = new FormData(form);
  const fields = readFields(byId("fields"));
  if (Object.keys(fields).length) compileDefinition({ schema: schemaId, fields });
  return { schema, ...Object.fromEntries(modelKeys.map(key => [key, input.get(key)])), taxonomies: [...assigned].sort(), fields };
}

function invalidate() {
  generation++;
  preview = null;
  byId("apply").disabled = true;
  byId("preview-result").hidden = true;
}

async function cms(path, body) {
  const token = byId("session").value;
  const response = await fetch(path, {
    method: body ? "POST" : "GET", credentials: "omit",
    headers: { Authorization: "Bearer " + token, ...(body && { "Content-Type": "application/json" }) }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Model operation failed.");
  return result;
}

function perform(action, report = status) {
  return async event => {
    event.preventDefault();
    try { await action(); } catch (error) { report(error.message); }
  };
}

function modelOptions() {
  byId("models").replaceChildren(new Option("New model", ""), ...models.map(model => new Option(model.label, model.type_key)));
}

function showPreview(result) {
  const list = (id, messages) => byId(id).replaceChildren(...messages.map(message => {
    const row = document.createElement("li");
    row.textContent = message;
    return row;
  }));
  list("conflicts", result.conflicts.map(issue => (issue.taxonomy ?? "Entry " + issue.entry_id) + " · " + issue.reason));
  list("taxonomy-changes", [
    ...result.taxonomyChanges.added.map(key => "Assign " + key),
    ...result.taxonomyChanges.removed.map(item => "Remove assignment " + item.key + " · " + item.linked_entries + " linked entries retain their terms."),
  ]);
  const { published, draft, other } = result.checkedStatuses;
  byId("impact").textContent = published + " published · " + draft + " draft · " + other + " other entries reviewed";
  byId("preview-result").hidden = false;
}

byId("add").addEventListener("click", () => { addField(byId("fields")); invalidate(); });
form.addEventListener("input", invalidate);
byId("session").addEventListener("input", invalidate);
byId("load").addEventListener("click", perform(async () => {
  const result = await cms("/v1/models");
  const selected = byId("models").value;
  models = result.models;
  taxonomies = result.taxonomies;
  modelOptions();
  byId("models").value = models.some(model => model.type_key === selected) ? selected : "";
  renderTaxonomies();
  invalidate();
  status("Loaded " + models.length + " models and " + taxonomies.length + " taxonomies.");
}));
byId("models").addEventListener("change", () => {
  const model = models.find(model => model.type_key === byId("models").value);
  load(model);
  setMigration(model);
  status("");
});
byId("source").addEventListener("change", perform(async () => {
  const file = byId("source").files[0];
  if (!file || file.size > 65_536) throw new Error("Choose a portable model file up to 64 KiB.");
  invalidate();
  const importGeneration = generation;
  const bytes = await file.arrayBuffer();
  if (importGeneration !== generation) return;
  const model = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!isObject(model) || model.schema !== schema ||
      Object.keys(model).some(key => ![...modelKeys, "schema", "taxonomies", "fields"].includes(key)) ||
      !modelKeys.every(name => typeof model[name] === "string") ||
      !Array.isArray(model.taxonomies) || !model.taxonomies.every(key => /^[a-z][a-z0-9_-]{1,63}$/u.test(key)) ||
      !isObject(model.fields)) throw new Error("Choose a Kujo portable model.");
  if (Object.keys(model.fields).length) compileDefinition({ schema: schemaId, fields: model.fields });
  byId("models").value = models.some(item => item.type_key === model.type_key) ? model.type_key : "";
  load(model);
  setMigration(models.find(item => item.type_key === model.type_key));
  status("Portable model imported. Preview the changes before applying.");
}));
byId("export").addEventListener("click", perform(() => {
  const data = definition();
  const href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = href;
  link.download = data.type_key ? data.type_key + ".json" : "content-model.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}));
form.addEventListener("submit", perform(async () => {
  invalidate();
  const requestGeneration = generation;
  const result = await cms("/v1/models/preview", definition());
  if (requestGeneration !== generation) return;
  showPreview(result);
  status("Previewed " + result.action + " · " + result.conflicts.length + " conflicts.");
  preview = result;
  byId("apply").disabled = result.conflicts.length > 0 || !result.changed;
}));
byId("apply").addEventListener("click", perform(async () => {
  const draft = preview;
  if (!draft) return;
  invalidate();
  const applyGeneration = generation;
  const result = await cms("/v1/models/apply", { model: draft.model, token: draft.token });
  models = [...models.filter(model => model.type_key !== result.model.type_key), result.model]
    .sort((a, b) => a.label.localeCompare(b.label));
  if (applyGeneration === generation) {
    modelOptions();
    byId("models").value = result.model.type_key;
    load(result.model);
    setMigration(result.model);
  }
  status(result.applied ? "Model saved." : "Model is current.");
}));
byId("migration").addEventListener("submit", perform(async () => {
  const target = byId("models").value;
  const from = byId("rename-from").value;
  const to = byId("rename-to").value.trim();
  const result = await cms("/v1/models/migration-preview", { type_key: target, from, to });
  if (byId("models").value !== target || byId("rename-from").value !== from || byId("rename-to").value.trim() !== to) return;
  byId("migration-status").textContent = "Rename " + result.from + " to " + result.to + " would update " +
    result.affected + " of " + result.checked + " entries. No changes applied.";
}, message => { byId("migration-status").textContent = message; }));

byId("load").disabled = false;
