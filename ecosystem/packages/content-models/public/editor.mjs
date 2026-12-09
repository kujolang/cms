const byId = id => document.getElementById(id);
const form = byId("model");
const status = message => { byId("status").textContent = message; };
const schema = "kujo.cms.content-model/v1";
const types = ["text", "number", "boolean", "date", "select", "multi_select", "media", "relationship", "group", "repeater"];
const fieldOptions = new Set(["label", "required", "type"]);
let preview;
let models = [];

function editable(value = {}, label, type = "text") {
  const element = document.createElement("label");
  const input = document.createElement(type === "textarea" ? "textarea" : "input");
  if (type === "checkbox") { input.type = type; input.checked = value === true; }
  else input.value = value;
  element.append(label + " ", input);
  return { element, input };
}

function addField(name = "", descriptor = {}) {
  const row = document.createElement("fieldset");
  const key = editable(name, "Field key");
  const label = editable(descriptor.label ?? "", "Field label");
  const required = editable(descriptor.required ?? false, "Required", "checkbox");
  const type = document.createElement("select");
  const typeLabel = document.createElement("label");
  typeLabel.append("Field type ", type);
  for (const item of types) type.add(new Option(item, item));
  type.value = descriptor.type ?? "text";
  const extra = Object.fromEntries(Object.entries(descriptor).filter(([property]) => !fieldOptions.has(property)));
  const options = editable(Object.keys(extra).length ? JSON.stringify(extra) : "", "Type options (JSON)", "textarea");
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove field";
  remove.addEventListener("click", () => { row.remove(); invalidate(); });
  row.append(key.element, label.element, typeLabel, required.element, options.element, remove);
  row.read = () => [key.input.value.trim(), {
    ...(options.input.value && JSON.parse(options.input.value)), type: type.value,
    ...(label.input.value && { label: label.input.value }), required: required.input.checked,
  }];
  byId("fields").append(row);
}

function load(model) {
  for (const name of ["type_key", "label", "singular_label", "description"]) form.elements.namedItem(name).value = model?.[name] ?? "";
  form.elements.namedItem("taxonomies").value = model?.taxonomies.join(", ") ?? "";
  byId("fields").replaceChildren();
  for (const [key, descriptor] of Object.entries(model?.fields ?? {})) addField(key, descriptor);
  invalidate();
}

function definition() {
  const input = new FormData(form);
  const fields = [...byId("fields").children].map(row => row.read());
  if (new Set(fields.map(([key]) => key)).size !== fields.length) throw new Error("Field keys must be unique.");
  return { schema, type_key: input.get("type_key"), label: input.get("label"), singular_label: input.get("singular_label"),
    description: input.get("description"), taxonomies: input.get("taxonomies").split(",").map(item => item.trim()).filter(Boolean),
    fields: Object.fromEntries(fields) };
}

function invalidate() {
  preview = null;
  byId("apply").disabled = true;
  byId("conflicts").replaceChildren();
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

function perform(action) {
  return async event => {
    event.preventDefault();
    try { await action(); } catch (error) { status(error.message); }
  };
}

byId("add").addEventListener("click", () => { addField(); invalidate(); });
form.addEventListener("input", invalidate);
byId("session").addEventListener("input", invalidate);
byId("load").addEventListener("click", perform(async () => {
  const result = await cms("/v1/models");
  models = result.models;
  byId("models").replaceChildren(new Option("New model", ""),
    ...models.map(model => new Option(model.label, model.type_key)));
  status("Loaded " + models.length + " models.");
}));
byId("models").addEventListener("change", () => load(models.find(model => model.type_key === byId("models").value)));
byId("source").addEventListener("change", perform(async () => {
  const file = byId("source").files[0];
  if (!file || file.size > 65_536) throw new Error("Choose a portable model file up to 64 KiB.");
  const model = JSON.parse(await file.text());
  if (model.schema !== schema) throw new Error("Choose a Kujo portable model.");
  load(model);
  status("Model loaded. Review and preview the changes.");
}));
byId("export").addEventListener("click", perform(() => {
  const data = definition();
  const href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = href;
  link.download = "content-model.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}));
form.addEventListener("submit", perform(async () => {
  invalidate();
  const result = await cms("/v1/models/preview", definition());
  const conflictList = byId("conflicts");
  for (const issue of result.conflicts) {
    const line = document.createElement("li");
    line.textContent = (issue.taxonomy ?? "Entry " + issue.entry_id) + " · " + issue.reason;
    conflictList.append(line);
  }
  status("Previewed " + result.action + " · " + result.checked + " entries reviewed · " + result.conflicts.length + " conflicts.");
  preview = result;
  byId("apply").disabled = result.conflicts.length > 0 || !result.changed;
}));
byId("apply").addEventListener("click", perform(async () => {
  const draft = preview;
  if (!draft) return;
  invalidate();
  const result = await cms("/v1/models/apply", { model: draft.model, token: draft.token });
  status(result.applied ? "Model saved." : "Model is current.");
}));
