import { blockDesign, pageDesign, renderDocument } from "/blocks.mjs";
import { blockFields, blockTypes, button, element, field } from "/block-fields.mjs";

const byId = id => document.getElementById(id);
const sections = byId("sections");
const preview = byId("preview");
const notice = byId("notice");
const layoutControl = byId("layout");
const viewport = byId("viewport");
const autosave = byId("autosave");
const library = byId("library");
const undo = byId("undo");
const redo = byId("redo");
const saveButton = byId("save");
const maxGroupSize = 60;
const maxDepth = 4;
const status = message => { byId("status").textContent = message; };

let entry, documentState, savedDocument, layout, activeSession, drag, inputGroup, timer, previewTimer, copiedStyle;
let history = [], forwardHistory = [], saving = false, opening = false, previewValid = false;
let rows = new WeakMap();
let styleOpen = new WeakSet();

async function api(id, value, session = activeSession) {
  const request = await fetch("/v1/drafts/" + id, {
    method: value ? "POST" : "GET", credentials: "omit", redirect: "error",
    headers: { Authorization: "Bearer " + session, ...(value && { "Content-Type": "application/json" }) },
    ...(value && { body: JSON.stringify(value) }),
  });
  const result = await request.json();
  if (!request.ok) throw new Error(result.error || "Page operation failed.");
  return result;
}

function dirty() {
  return entry && (layout !== entry.layout || JSON.stringify(documentState) !== savedDocument);
}

function showNotice(message) {
  if (notice.textContent !== message) notice.textContent = message;
  notice.hidden = !message;
}

function blockError(error) {
  const [path, ...parts] = error.message.split(": ");
  const first = /^document\.blocks\[(\d+)\]/u.exec(path);
  const location = first ? "Block " + (Number(first[1]) + 1) + " · " + blockTypes[documentState.blocks[first[1]]?.type]?.name : "Page content";
  const fieldName = /\.([a-z_]+)(?:\[\d+\])*$/u.exec(path)?.[1];
  const labels = { src: "media URL", href: "link URL", captions: "captions URL", alt: "alt text",
    text: "text", caption_language: "caption language", caption_label: "caption label", level: "heading level" };
  return location + (labels[fieldName] ? " · " + labels[fieldName] : "") + ": " + (parts.join(": ") || error.message) + ".";
}

function picture() {
  clearTimeout(previewTimer);
  try {
    const content = renderDocument(documentState, { preview: true, title: entry.title });
    previewValid = true;
    showNotice(entry.repair_required
      ? "This draft has invalid stored blocks. Add replacements and save manually to create a repair revision."
      : "");
    const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;self&apos;; img-src &apos;self&apos;; form-action &apos;none&apos;">' +
      '<link rel="stylesheet" href="/blocks.css"><link rel="stylesheet" href="/page-builder.css"><body class="preview-page"><article class="layout-' +
      layout + '">' + content + "</article></body></html>";
    if (preview.srcdoc !== html) preview.srcdoc = html;
  } catch (error) {
    previewValid = false;
    showNotice(blockError(error));
  }
  const width = viewport.selectedOptions[0].textContent;
  preview.width = Number(viewport.value);
  byId("preview-status").textContent = previewValid ? "Draft · " + width : "Last valid preview · " + width;
  saveButton.disabled = saving || !previewValid;
  byId("draft-label").textContent = "Private draft · #" + entry.id + (dirty() ? " · Unsaved changes" : "");
  return previewValid;
}

function snapshot() {
  return { document: structuredClone(documentState), layout };
}

function remember() {
  history.push(snapshot());
  forwardHistory = [];
  redo.disabled = true;
  if (history.length > 30) history.shift();
  undo.disabled = false;
}

function schedule() {
  clearTimeout(timer);
  if (autosave.checked && previewValid && dirty() && !entry.repair_required) timer = setTimeout(save, 900);
}

function edit(control, operation) {
  if (inputGroup !== control) {
    remember();
    inputGroup = control;
    control.addEventListener("blur", () => { if (inputGroup === control) inputGroup = undefined; }, { once: true });
  }
  operation();
  clearTimeout(timer);
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { picture(); schedule(); }, 140);
}

function structure(operation, focusBlock, focusDesign) {
  inputGroup = undefined;
  remember();
  operation();
  draw();
  if (focusDesign) {
    const parent = focusBlock ? rows.get(focusBlock)?.closest(".block-card") : byId("page-design");
    parent?.querySelector(`${focusBlock ? ":scope > .block-style " : ""}[data-design="${focusDesign}"]`)?.focus({ preventScroll: true });
  } else if (focusBlock) rows.get(focusBlock)?.focus();
  picture();
  schedule();
}

function createBlock(group, index, type, focus = false) {
  if (group.length >= maxGroupSize) return;
  const block = { type, ...blockTypes[type].create() };
  structure(() => group.splice(index, 0, block), focus ? block : undefined);
}

function canDrop(group, ancestors) {
  if (!drag) return false;
  if (drag.type) return group.length < maxGroupSize;
  return (drag.group === group || group.length < maxGroupSize) && !ancestors.includes(drag.block);
}

function depthOf(block) {
  const groups = block.type === "columns" ? block.columns :
    block.type === "accordion" ? block.items.map(item => item.blocks) : [];
  return groups.length ? 1 + Math.max(0, ...groups.flat().map(depthOf)) : 0;
}

function move(from, start, to, insertion) {
  const target = from === to && start < insertion ? insertion - 1 : insertion;
  if (from === to && start === target) return;
  const block = from[start];
  structure(() => {
    from.splice(start, 1);
    to.splice(target, 0, block);
  }, block);
}

function endDrag() {
  drag = undefined;
  document.body.classList.remove("dragging");
  document.querySelector(".is-over")?.classList.remove("is-over");
}

function beginDrag(event, source) {
  drag = source;
  event.dataTransfer.effectAllowed = source.type ? "copy" : "move";
  event.dataTransfer.setData("text/plain", "Kujo block");
  document.body.classList.add("dragging");
}

function dropTarget(node, group, index, ancestors) {
  const level = ancestors.length + 1;
  const canPlace = () => canDrop(group, ancestors) &&
    level + (drag.type ? Number(["columns", "accordion"].includes(drag.type)) : depthOf(drag.block)) <= maxDepth;
  node.addEventListener("dragover", event => {
    if (!canPlace()) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = drag.type ? "copy" : "move";
    document.querySelector(".is-over")?.classList.remove("is-over");
    node.classList.add("is-over");
  });
  node.addEventListener("dragleave", () => node.classList.remove("is-over"));
  node.addEventListener("drop", event => {
    if (!canPlace()) return;
    event.preventDefault();
    event.stopPropagation();
    if (drag.type) createBlock(group, index, drag.type);
    else move(drag.group, drag.group.indexOf(drag.block), group, index);
    endDrag();
  });
  return node;
}

function renderGroup(group, ancestors = []) {
  const panel = element("div", "group");
  if (!group.length) {
    panel.append(dropTarget(element("p", "empty", ancestors.length ? "Drop a block here" :
      "Add a block from the library to start building this page."), group, 0, ancestors));
  }
  group.forEach((block, index) => {
    const info = blockTypes[block.type];
    const card = element("section", "block-card");
    card.dataset.blockType = block.type;
    const title = element("div", "block-title");
    const handle = button("⠿", () => {}, "drag-handle");
    handle.title = "Drag to move " + info.name;
    handle.setAttribute("aria-label", handle.title);
    handle.draggable = true;
    handle.tabIndex = -1;
    handle.addEventListener("dragstart", event => beginDrag(event, { block, group }));
    handle.addEventListener("dragend", endDrag);
    title.append(handle, element("h3", "", info.name));
    const actions = element("div", "block-actions");
    const up = button("Up", () => move(group, index, group, index - 1));
    const down = button("Down", () => move(group, index, group, index + 2));
    up.setAttribute("aria-label", "Move " + info.name + " up");
    down.setAttribute("aria-label", "Move " + info.name + " down");
    up.disabled = index === 0;
    down.disabled = index === group.length - 1;
    const duplicate = button("Duplicate", () => {
      const copy = structuredClone(block);
      structure(() => group.splice(index + 1, 0, copy), copy);
    });
    duplicate.disabled = group.length >= maxGroupSize;
    const remove = button("Remove", () => {
      const next = group[index + 1] ?? group[index - 1];
      structure(() => group.splice(index, 1), next);
      if (!next) library.querySelector("button:not([hidden])")?.focus();
    }, "remove");
    actions.append(up, down, duplicate, remove);
    const head = element("div", "block-header");
    head.append(title, actions);
    card.append(head, blockFields(block, {
      edit, structure, nested: child => renderGroup(child, [...ancestors, block]),
    }), blockStylePanel(block));
    rows.set(block, handle);
    panel.append(dropTarget(element("div", "drop-slot"), group, index, ancestors), card);
  });
  if (group.length) panel.append(dropTarget(element("div", "drop-slot"), group, group.length, ancestors));
  if (ancestors.length && group.length < maxGroupSize) {
    const types = element("select");
    for (const [key, { name }] of Object.entries(blockTypes)) {
      if (ancestors.length + 1 < maxDepth || !["columns", "accordion"].includes(key)) types.add(new Option(name, key));
    }
    const controls = element("div", "group-tools");
    controls.append(field("Block type", types), button("Add block", () => createBlock(group, group.length, types.value, true)));
    panel.append(controls);
  }
  return panel;
}

const designLabels = {
  palette: "Color palette", typeface: "Typeface", rhythm: "Block spacing",
  surface: "Background", padding: "Inner spacing", alignment: "Text alignment",
  corners: "Corners", width: "Block width", text_size: "Text size",
};

function designControls(target, property, options) {
  const controls = element("div", "design-controls");
  const settings = target[property] ?? {};
  for (const [key, values] of Object.entries(options)) {
    const control = element("select");
    control.dataset.design = key;
    control.add(new Option("Default", ""));
    for (const value of values) {
      control.add(new Option(value[0].toUpperCase() + value.slice(1), value));
    }
    control.value = settings[key] ?? "";
    control.addEventListener("change", () => structure(() => {
      const current = { ...target[property] };
      if (control.value) current[key] = control.value;
      else delete current[key];
      if (Object.keys(current).length) target[property] = current;
      else delete target[property];
    }, target.type ? target : undefined, key));
    controls.append(field(designLabels[key], control));
  }
  const reset = button("Reset styles", () => structure(() => { delete target[property]; }, target.type ? target : undefined));
  reset.disabled = !Object.keys(settings).length;
  controls.append(reset);
  return controls;
}

function blockStylePanel(block) {
  const panel = element("details", "block-style");
  panel.open = Boolean(block.style) || styleOpen.has(block);
  panel.addEventListener("toggle", () => {
    if (panel.open) styleOpen.add(block);
    else styleOpen.delete(block);
  });
  const actions = element("div", "block-actions style-actions");
  const copyStyle = button("Copy styles", () => {
    copiedStyle = { ...block.style };
    for (const control of sections.querySelectorAll("[data-paste-style]")) control.disabled = false;
    status("Block styles copied.");
  });
  copyStyle.disabled = !block.style;
  const pasteStyle = button("Paste styles", () => {
    styleOpen.add(block);
    structure(() => { block.style = { ...copiedStyle }; }, block);
    status("Block styles applied.");
  });
  pasteStyle.dataset.pasteStyle = "";
  pasteStyle.disabled = !copiedStyle;
  actions.append(copyStyle, pasteStyle);
  panel.append(element("summary", "", "Block styles"), designControls(block, "style", blockDesign), actions);
  return panel;
}

function draw() {
  rows = new WeakMap();
  sections.replaceChildren(renderGroup(documentState.blocks));
  byId("page-design").replaceChildren(designControls(documentState, "appearance", pageDesign));
  const count = documentState.blocks.length;
  byId("block-count").textContent = count + (count === 1 ? " block" : " blocks");
}

async function save() {
  if (saving || opening || !entry || !picture()) return;
  clearTimeout(timer);
  saving = true;
  saveButton.disabled = true;
  const draft = entry;
  const snapshot = structuredClone(documentState);
  const savedLayout = layout;
  status("Saving draft…");
  try {
    const result = await api(draft.id, { document: snapshot, layout: savedLayout, revision: draft.revision });
    entry = result;
    savedDocument = JSON.stringify(snapshot);
    status(result.saved ? "Saved revision " + result.revision_id + "." : "Draft is current.");
  } catch (error) {
    status(error.message);
    autosave.checked = false;
  } finally {
    saving = false;
    picture();
    schedule();
  }
}

byId("open").addEventListener("submit", async event => {
  event.preventDefault();
  if (saving) { status("Wait for the current save."); return; }
  if (opening) return;
  if (dirty() && !window.confirm("Open another draft and discard unsaved changes?")) return;
  opening = true;
  const openButton = byId("open").querySelector("button");
  openButton.disabled = true;
  byId("workspace").inert = true;
  clearTimeout(timer);
  status("Opening draft…");
  try {
    const session = byId("session").value.trim() || activeSession;
    entry = await api(Number(byId("draft").value), null, session);
    activeSession = session;
    byId("session").value = "";
    byId("session").required = false;
    byId("draft-help").textContent = "Enter a draft ID. Leave the session blank to reuse the current session.";
    history = [];
    forwardHistory = [];
    copiedStyle = undefined;
    styleOpen = new WeakSet();
    inputGroup = undefined;
    documentState = structuredClone(entry.document);
    savedDocument = JSON.stringify(documentState);
    layoutControl.value = layout = entry.layout;
    byId("title").textContent = entry.title;
    byId("workspace").hidden = false;
    byId("connection-label").textContent = "Switch draft";
    byId("connection").open = false;
    undo.disabled = true;
    if (entry.repair_required) autosave.checked = false;
    draw();
    picture();
    status("Editing a private draft.");
    window.scrollTo(0, 0);
    byId("title").focus({ preventScroll: true });
  } catch (error) { status(error.message); schedule(); }
  finally { opening = false; openButton.disabled = false; byId("workspace").inert = false; }
});

for (const [type, info] of Object.entries(blockTypes)) {
  const tile = button(info.name, () => createBlock(documentState.blocks, documentState.blocks.length, type, true), "library-block");
  const icon = element("span", "block-symbol", info.icon);
  icon.setAttribute("aria-hidden", "true");
  tile.prepend(icon);
  tile.dataset.name = info.name.toLowerCase();
  tile.draggable = true;
  tile.addEventListener("dragstart", event => beginDrag(event, { type }));
  tile.addEventListener("dragend", endDrag);
  library.append(tile);
}
byId("block-search").addEventListener("input", event => {
  const query = event.target.value.trim().toLowerCase();
  for (const tile of library.children) tile.hidden = !tile.dataset.name.includes(query);
  byId("library-empty").hidden = [...library.children].some(tile => !tile.hidden);
});
function restore(from, to) {
  const prior = from.pop();
  if (!prior) return;
  to.push(snapshot());
  inputGroup = undefined;
  documentState = prior.document;
  layoutControl.value = layout = prior.layout;
  undo.disabled = !history.length;
  redo.disabled = !forwardHistory.length;
  draw();
  picture();
  schedule();
}
undo.addEventListener("click", () => restore(history, forwardHistory));
redo.addEventListener("click", () => restore(forwardHistory, history));
layoutControl.addEventListener("change", () => structure(() => { layout = layoutControl.value; }));
viewport.addEventListener("change", picture);
byId("expand-preview").addEventListener("click", event => {
  const expanded = document.querySelector(".workbench").classList.toggle("preview-expanded");
  event.currentTarget.textContent = expanded ? "Back to editing" : "Expand";
  event.currentTarget.setAttribute("aria-expanded", String(expanded));
});
saveButton.addEventListener("click", save);
autosave.addEventListener("change", schedule);
window.addEventListener("beforeunload", event => {
  if (!dirty()) return;
  event.preventDefault();
  event.returnValue = true;
});
