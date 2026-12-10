import { fieldTypes, formDefinition, isVisible, statusValues } from "/assets/form.mjs";

const workspace = document.getElementById("workspace");
const notice = document.getElementById("notice");
const title = document.getElementById("title");

function element(tag, text = "", properties = {}) {
  const item = Object.assign(document.createElement(tag), properties);
  if (text) item.textContent = text;
  return item;
}

function fieldLabel(label, input) {
  const wrapper = element("label", input.type === "checkbox" ? "" : label);
  wrapper.append(input);
  if (input.type === "checkbox") wrapper.append(label);
  return wrapper;
}

function chooser(options, value = "") {
  const list = element("select");
  for (const [key, label] of options) list.append(element("option", label, { value: key }));
  list.value = value;
  return list;
}

function button(label, action, secondary = false) {
  const control = element("button", label, { type: "button", className: secondary ? "secondary" : "" });
  control.addEventListener("click", async () => {
    control.disabled = true;
    try { await action(); } catch (error) { notice.textContent = error.message; }
    finally { control.disabled = false; }
  });
  return control;
}

async function api(path, { bearer = "", body } = {}) {
  const headers = bearer ? { authorization: "Bearer " + bearer } : {};
  if (body) headers["content-type"] = "application/json";
  const response = await fetch(path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed.");
  return result;
}

function renderFields(fields, container) {
  const rows = fields.map((field) => {
    let input;
    if (field.type === "select") input = chooser([["", "Choose an option"], ...field.options.map((value) => [value, value])]);
    else if (field.type === "textarea") input = element("textarea", "", { maxLength: 2000 });
    else input = element("input", "", { type: field.type, maxLength: 250 });
    input.required = field.required;
    input.name = field.key;
    const label = fieldLabel(field.label, input);
    container.append(label);
    return { field, input, label };
  });
  function selectedValues() {
    const values = Object.create(null);
    for (const { field, input, label } of rows) {
      const visible = isVisible(field, values);
      label.hidden = !visible;
      input.disabled = !visible;
      if (visible) values[field.key] = field.type === "checkbox" ? input.checked : input.value;
    }
    return values;
  }
  selectedValues();
  container.addEventListener("change", selectedValues);
  return selectedValues;
}

async function visitorForm(key) {
  const route = "/v1/forms/" + encodeURIComponent(key);
  const definition = await api(route);
  title.textContent = definition.label;
  document.title = definition.label;
  const box = element("section");
  const form = element("form");
  const selectedValues = renderFields(definition.fields, form);
  const honeypot = element("input", "", { type: "text", tabIndex: -1, autocomplete: "off", maxLength: 200 });
  const honeyLabel = fieldLabel("Leave this empty", honeypot);
  honeyLabel.className = "honeypot";
  honeyLabel.setAttribute("aria-hidden", "true");
  const submit = element("button", "Submit", { type: "submit" });
  form.append(honeyLabel, submit);
  box.append(form);
  workspace.append(box);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    notice.textContent = "";
    try {
      await api(route + "/submissions", {
        body: { revision: definition.revision, values: selectedValues(), website: honeypot.value },
      });
      form.reset();
      selectedValues();
      notice.textContent = "Your response was received.";
    } catch (error) { notice.textContent = error.message; }
    finally { submit.disabled = false; }
  });
}

function admin() {
  const access = element("section");
  const credential = element("input", "", { type: "password", autocomplete: "off" });
  const studio = element("div");
  const call = (path, body) => api("/v1/admin/" + path, { bearer: credential.value, body });
  const connect = button("Open workspace", async () => {
    const [forms, templates] = await Promise.all([call("forms"), call("templates")]);
    notice.textContent = "Workspace open.";
    studio.replaceChildren();
    buildEditor(forms.items, templates.items, call, studio);
    buildInbox(call, studio);
  });
  access.append(fieldLabel("Administration bearer", credential), connect, button("Lock", () => {
    credential.value = "";
    studio.replaceChildren();
    notice.textContent = "Workspace locked.";
  }, true));
  workspace.append(access, studio);
}

function buildEditor(initialForms, templates, call, studio) {
  const available = new Map(initialForms.map((form) => [form.key, form]));
  const section = element("section");
  const pick = chooser([["", "New form"], ...initialForms.map(({ key, label }) => [key, label])]);
  const template = chooser([["", "Choose a template"], ...templates.map(({ key, label }) => [key, label])]);
  const name = element("input", "", { type: "text", maxLength: 120 });
  const key = element("input", "", { type: "text", maxLength: 48 });
  const published = element("input", "", { type: "checkbox" });
  const canvas = element("div");
  const publishedLink = element("p");
  const preview = element("div");
  const copyKey = element("input", "", { type: "text", maxLength: 48 });
  const copy = button("Duplicate as draft", async () => {
    const stored = await call("forms", {
      key: copyKey.value, revision: 0, definition: { label: name.value, published: false, fields },
    });
    selectStored(stored);
    notice.textContent = "Draft duplicated.";
  }, true);
  const duplication = element("div");
  duplication.append(fieldLabel("New draft key", copyKey), copy);
  let fields = [];
  let revision = 0;

  function redraw() {
    canvas.replaceChildren();
    fields.forEach((field, index) => {
      const row = element("fieldset");
      row.append(element("legend", field.label || `Field ${index + 1}`));
      const layout = element("div", "", { className: "grid" });
      const label = element("input", "", { value: field.label, maxLength: 120 });
      label.addEventListener("input", () => { field.label = label.value; });
      const fieldKey = element("input", "", { value: field.key, maxLength: 48 });
      fieldKey.addEventListener("change", () => { field.key = fieldKey.value; redraw(); });
      const type = chooser(fieldTypes.map((value) => [value, value]), field.type);
      type.addEventListener("change", () => {
        field.type = type.value;
        if (type.value === "select") field.options = ["First option", "Second option"];
        else delete field.options;
        redraw();
      });
      const required = element("input", "", { type: "checkbox", checked: field.required });
      required.addEventListener("change", () => { field.required = required.checked; });
      layout.append(fieldLabel("Label", label), fieldLabel("Field key", fieldKey), fieldLabel("Type", type), fieldLabel("Required", required));
      if (field.type === "select") {
        const options = element("textarea", "", { value: field.options.join("\n") });
        options.addEventListener("change", () => { field.options = options.value.split("\n").map((value) => value.trim()).filter(Boolean); redraw(); });
        layout.append(fieldLabel("Options, one per line", options));
      }
      const conditions = fields.slice(0, index).flatMap((prior) => {
        const options = prior.type === "checkbox" ? [false, true] : prior.options ?? [];
        return options.map((equals) => {
          const encoded = JSON.stringify({ field: prior.key, equals });
          return [encoded, `${prior.label} = ${equals}`];
        });
      });
      const visibility = chooser([["", "Always"], ...conditions], field.when ? JSON.stringify(field.when) : "");
      visibility.addEventListener("change", () => {
        if (visibility.value) field.when = JSON.parse(visibility.value);
        else delete field.when;
      });
      layout.append(fieldLabel("Show this field when", visibility));
      row.append(layout, button("Remove field", () => { fields.splice(index, 1); redraw(); }, true));
      canvas.append(row);
    });
  }

  function load(form) {
    revision = form?.revision ?? 0;
    key.value = form?.key ?? "";
    key.disabled = revision > 0;
    name.value = form?.label ?? "";
    published.checked = form?.published ?? false;
    fields = structuredClone(form?.fields ?? []);
    copyKey.value = "";
    duplication.hidden = revision === 0;
    preview.replaceChildren();
    publishedLink.replaceChildren();
    if (published.checked && revision) {
      publishedLink.append(element("a", "Open published form", { href: "/forms/" + encodeURIComponent(key.value) }));
    }
    redraw();
  }
  function selectStored(stored) {
    available.set(stored.key, stored);
    const option = [...pick.options].find((item) => item.value === stored.key);
    if (option) option.textContent = stored.label;
    else pick.append(element("option", stored.label, { value: stored.key }));
    pick.value = stored.key;
    load(stored);
  }
  pick.addEventListener("change", () => load(available.get(pick.value)));
  section.append(
    element("h2", "Design a form"),
    fieldLabel("Saved form", pick),
    fieldLabel("Reusable template", template),
    button("Start with template", () => {
      const selected = templates.find((entry) => entry.key === template.value);
      if (selected) { pick.value = ""; load(selected); }
    }, true),
    fieldLabel("Public title", name),
    fieldLabel("Form key", key),
    fieldLabel("Published", published),
    canvas,
    button("Add field", () => {
      if (fields.length >= 24) throw new Error("A form can have at most 24 fields.");
      let index = fields.length + 1;
      while (fields.some((field) => field.key === "field-" + index)) index += 1;
      fields.push({ key: "field-" + index, type: "text", label: "New field", required: false });
      redraw();
    }, true),
    button("Save form", async () => {
      const stored = await call("forms", {
        key: key.value, revision, definition: { label: name.value, published: published.checked, fields },
      });
      selectStored(stored);
      notice.textContent = "Form saved.";
    }),
    button("Preview current form", () => {
      preview.replaceChildren();
      const definition = formDefinition({ label: name.value, published: published.checked, fields });
      const samples = element("fieldset");
      samples.append(element("legend", definition.label + " preview"));
      renderFields(definition.fields, samples);
      preview.append(samples, button("Close preview", () => { preview.replaceChildren(); }, true));
    }, true),
    publishedLink,
    preview,
    duplication,
  );
  load();
  studio.append(section);
}

function buildInbox(call, studio) {
  const section = element("section");
  const status = chooser([["", "All statuses"], ...statusValues.map((value) => [value, value])]);
  const list = element("div");
  let offset = 0;
  async function refresh() {
    const { items } = await call("inbox?" + new URLSearchParams({ status: status.value, offset: String(offset) }));
    list.replaceChildren();
    if (!items.length) list.append(element("p", "No submissions found."));
    for (const item of items) {
      const row = element("fieldset");
      const move = chooser(statusValues.map((value) => [value, value]), item.status);
      const values = element("dl");
      function renderValues(labels = new Map()) {
        values.replaceChildren();
        for (const [key, value] of Object.entries(item.values)) {
          values.append(element("dt", labels.get(key) ?? key), element("dd", String(value)));
        }
      }
      renderValues();
      row.append(
        element("legend", item.key + " · " + item.created_at),
        values,
        button("Load labels from revision " + item.revision, async () => {
          const snapshot = await call("forms/" + item.key + "/revisions/" + item.revision);
          renderValues(new Map(snapshot.fields.map(field => [field.key, field.label])));
          notice.textContent = "Showing field labels from the submitted revision.";
        }, true),
        fieldLabel("Moderation status", move),
        element("p", "Notification " + item.notification),
        button("Save status", async () => {
          await call("inbox/" + item.id, { status: move.value });
          notice.textContent = "Moderation status saved.";
          await refresh();
        }),
      );
      if (["failed", "pending"].includes(item.notification)) row.append(button("Retry notification", async () => {
        await call("inbox/" + item.id + "/notify", {});
        notice.textContent = "Notification retry started.";
      }, true));
      list.append(row);
    }
    if (offset > 0) list.append(button("Previous page", async () => { offset -= 25; await refresh(); }, true));
    if (items.length === 25) list.append(button("Next page", async () => { offset += 25; await refresh(); }, true));
  }
  section.append(element("h2", "Submission inbox"), fieldLabel("Status", status), button("Load inbox", async () => {
    offset = 0;
    await refresh();
  }, true), list);
  studio.append(section);
}

if (location.pathname === "/admin") admin();
else void visitorForm(location.pathname.split("/").at(-1)).catch((error) => { notice.textContent = error.message; });
