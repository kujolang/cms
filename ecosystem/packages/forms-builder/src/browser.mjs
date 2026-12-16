import { fieldTypes, formDefinition, formDesign, isVisible, statusValues } from "/assets/form.mjs";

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
    try { await action(); } catch (error) { if (error.name !== "AbortError") notice.textContent = error.message; }
    finally { control.disabled = false; }
  });
  return control;
}

async function api(path, { bearer = "", body, signal } = {}) {
  const headers = bearer ? { authorization: "Bearer " + bearer } : {};
  if (body) headers["content-type"] = "application/json";
  try {
    const response = await fetch(path, { method: body ? "POST" : "GET", headers, signal, body: body ? JSON.stringify(body) : undefined });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Request failed.");
    return result;
  } finally { signal?.throwIfAborted(); }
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

function presentationClass(presentation = {}) {
  const classes = ["form-presentation"];
  for (const [key, options] of Object.entries(formDesign)) {
    if (options.includes(presentation[key])) classes.push(key + "-" + presentation[key].replaceAll("_", "-"));
  }
  return classes.join(" ");
}

async function visitorForm(key) {
  const route = "/v1/forms/" + encodeURIComponent(key);
  const definition = await api(route);
  title.textContent = definition.label;
  document.title = definition.label;
  const box = element("section");
  const form = element("form", "", { className: presentationClass(definition.presentation) });
  const selectedValues = renderFields(definition.fields, form);
  const honeypot = element("input", "", { type: "text", tabIndex: -1, autocomplete: "off", maxLength: 200 });
  const honeyLabel = fieldLabel("Leave this empty", honeypot);
  honeyLabel.className = "honeypot";
  honeyLabel.setAttribute("aria-hidden", "true");
  const submit = element("button", definition.presentation?.submit_label ?? "Submit", { type: "submit" });
  submit.className = "form-submit";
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
      notice.textContent = definition.presentation?.success_message ?? "Your response was received.";
    } catch (error) { if (error.name !== "AbortError") notice.textContent = error.message; }
    finally { submit.disabled = false; }
  });
}

function admin() {
  const access = element("section");
  const credential = element("input", "", { type: "password", autocomplete: "off" });
  const studio = element("div");
  let session;
  const connect = button("Open workspace", async () => {
    session?.abort();
    studio.replaceChildren();
    const controller = new AbortController();
    session = controller;
    const bearer = credential.value.trim();
    credential.value = "";
    const call = (path, body) => api("/v1/admin/" + path, { bearer, body, signal: controller.signal });
    const [forms, templates] = await Promise.all([call("forms"), call("templates")]);
    notice.textContent = "Workspace open.";
    buildEditor(forms.items, templates.items, call, studio);
    buildInbox(call, studio);
  });
  access.append(fieldLabel("Administration bearer", credential), connect, button("Lock", () => {
    session?.abort();
    session = undefined;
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
  const design = element("details");
  const designFields = element("div", "", { className: "grid" });
  const designLabels = { palette: "Color palette", density: "Field spacing", layout: "Field layout" };
  const appearance = new Map(Object.entries(formDesign).map(([setting, values]) => {
    const input = chooser([["", "Default"], ...values.map(value => [value, value.replaceAll("_", " ")])]);
    designFields.append(fieldLabel(designLabels[setting], input));
    return [setting, input];
  }));
  for (const [setting, label, maxLength] of [["submit_label", "Submit button label", 60], ["success_message", "Success message", 240]]) {
    const input = element("input", "", { maxLength });
    appearance.set(setting, input);
    designFields.append(fieldLabel(label, input));
  }
  design.append(element("summary", "Form styles and messages"), designFields);

  function currentDefinition(isPublished = published.checked) {
    const presentation = Object.fromEntries([...appearance].flatMap(([setting, input]) =>
      input.value.trim() ? [[setting, input.value.trim()]] : []));
    return { label: name.value, published: isPublished, fields, ...(Object.keys(presentation).length ? { presentation } : {}) };
  }
  const copyKey = element("input", "", { type: "text", maxLength: 48 });
  const copy = button("Duplicate as draft", async () => {
    const stored = await call("forms", {
      key: copyKey.value, revision: 0, definition: currentDefinition(false),
    });
    selectStored(stored);
    notice.textContent = "Draft duplicated.";
  }, true);
  const duplication = element("div");
  duplication.append(fieldLabel("New draft key", copyKey), copy);
  let fields = [];
  let revision = 0;
  let draggedField;

  function orderFields(from, to, move = false) {
    if (from < 0 || to < 0 || to >= fields.length || from === to) return false;
    const reordered = fields.slice();
    reordered.splice(to, 0, ...reordered.splice(from, 1));
    const known = new Set();
    for (const field of reordered) {
      if (field.when && !known.has(field.when.field)) {
        if (move) notice.textContent = "Keep a conditional field after the field it depends on.";
        return false;
      }
      known.add(field.key);
    }
    if (move) { fields = reordered; redraw(to); notice.textContent = "Field moved."; }
    return true;
  }

  function redraw(focus) {
    canvas.replaceChildren();
    fields.forEach((field, index) => {
      const row = element("fieldset");
      row.append(element("legend", field.label || `Field ${index + 1}`));
      row.className = "editor-field";
      const handle = button("Drag to move", () => {}, true);
      handle.classList.add("field-handle");
      handle.draggable = true;
      handle.tabIndex = -1;
      handle.addEventListener("dragstart", event => {
        draggedField = field;
        event.dataTransfer.setData("text/plain", "Form field");
        event.dataTransfer.effectAllowed = "move";
      });
      handle.addEventListener("dragend", () => { draggedField = undefined; });
      row.addEventListener("dragover", event => {
        if (draggedField && draggedField !== field) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      });
      row.addEventListener("drop", event => {
        if (!draggedField) return;
        event.preventDefault();
        orderFields(fields.indexOf(draggedField), index, true);
        draggedField = undefined;
      });
      const actions = element("div", "", { className: "field-actions" });
      const up = button("Move up", () => orderFields(index, index - 1, true), true);
      const down = button("Move down", () => orderFields(index, index + 1, true), true);
      up.disabled = !orderFields(index, index - 1);
      down.disabled = !orderFields(index, index + 1);
      actions.append(handle, up, down);
      row.append(actions);
      const layout = element("div", "", { className: "grid" });
      const label = element("input", "", { value: field.label, maxLength: 120 });
      label.addEventListener("input", () => { field.label = label.value; });
      const fieldKey = element("input", "", { value: field.key, maxLength: 48 });
      fieldKey.addEventListener("change", () => {
        const next = fieldKey.value;
        if (next === field.key) return;
        if (fields.some(candidate => candidate.key === next)) {
          fieldKey.value = field.key;
          notice.textContent = "Field keys must be distinct.";
          return;
        }
        const previous = field.key;
        field.key = next;
        for (const candidate of fields) if (candidate.when?.field === previous) candidate.when.field = next;
        redraw(index);
      });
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
      const when = field.when ? JSON.stringify(field.when) : "";
      if (when && !conditions.some(([value]) => value === when)) conditions.unshift([when, "Unavailable condition — choose a replacement"]);
      const visibility = chooser([["", "Always"], ...conditions], when);
      visibility.addEventListener("change", () => {
        if (visibility.value) field.when = JSON.parse(visibility.value);
        else delete field.when;
      });
      layout.append(fieldLabel("Show this field when", visibility));
      const remove = button("Remove field", () => { fields.splice(index, 1); redraw(); }, true);
      remove.disabled = fields.some(candidate => candidate.when?.field === field.key);
      if (remove.disabled) remove.title = "Change dependent field conditions before removing this field.";
      row.append(layout, remove);
      canvas.append(row);
      if (index === focus) handle.focus();

    });
  }

  function load(form) {
    revision = form?.revision ?? 0;
    key.value = form?.key ?? "";
    key.disabled = revision > 0;
    name.value = form?.label ?? "";
    published.checked = form?.published ?? false;
    fields = structuredClone(form?.fields ?? []);
    for (const [setting, input] of appearance) input.value = form?.presentation?.[setting] ?? "";
    copyKey.value = "";
    duplication.hidden = revision === 0;
    preview.replaceChildren();
    publishedLink.replaceChildren();
    if (published.checked && revision) {
      const path = "/forms/" + encodeURIComponent(key.value);
      publishedLink.append(element("a", "Open published form", { href: path }));
      const frame = element("iframe", "", { src: new URL(path, location.origin).href,
        title: form.label, loading: "lazy", width: "100%", height: "640", referrerPolicy: "no-referrer" });
      const snippet = element("textarea", "", { readOnly: true, rows: 4, value: frame.outerHTML });
      snippet.addEventListener("focus", () => snippet.select());
      publishedLink.append(fieldLabel("Embed code · configure FORMS_EMBED_ORIGIN for your site first", snippet));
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
    design,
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
        key: key.value, revision, definition: currentDefinition(),
      });
      selectStored(stored);
      notice.textContent = "Form saved.";
    }),
    button("Preview current form", () => {
      preview.replaceChildren();
      const definition = formDefinition(currentDefinition());
      const samples = element("fieldset", "", { className: presentationClass(definition.presentation) });
      samples.append(element("legend", definition.label + " preview"));
      renderFields(definition.fields, samples);
      const submit = element("button", definition.presentation?.submit_label ?? "Submit", { disabled: true, className: "form-submit" });
      samples.append(submit);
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
  let generation = 0;
  let offset = 0;
  status.addEventListener("change", () => {
    generation += 1;
    offset = 0;
    list.replaceChildren();
  });
  async function refresh(page = 0) {
    const requested = ++generation;
    const query = new URLSearchParams({ status: status.value, offset: String(page) });
    let result;
    try { result = await call("inbox?" + query); }
    catch (error) {
      if (requested === generation) throw error;
      return;
    }
    if (requested !== generation) return;
    offset = page;
    const { items, next_offset, truncated } = result;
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
          await refresh(offset);
        }),
      );
      if (["failed", "pending"].includes(item.notification)) row.append(button("Retry notification", async () => {
        await call("inbox/" + item.id + "/notify", {});
        notice.textContent = "Notification retry started.";
      }, true));
      list.append(row);
    }
    if (offset > 0) list.append(button("Previous page", () => refresh(Math.max(0, offset - 25)), true));
    if (next_offset !== null) list.append(button("Next page", () => refresh(next_offset), true));
    if (truncated) list.append(element("p", "Refine the filters to see more submissions."));
  }
  section.append(element("h2", "Submission inbox"), fieldLabel("Status", status), button("Load inbox", () => refresh(), true), list);
  studio.append(section);
}

if (location.pathname === "/admin") admin();
else void visitorForm(location.pathname.split("/").at(-1)).catch((error) => { notice.textContent = error.message; });
