import { renderDocument } from "/blocks.mjs";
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
const saveButton = byId("save");
const maxGroupSize = 60;
const maxDepth = 4;
const status = message => { byId("status").textContent = message; };

let entry, documentState, savedDocument, layout, activeSession, drag, inputGroup, timer, previewTimer;
let history = [], saving = false, opening = false, previewValid = false;
let rows = new WeakMap();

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

function escaped(value) {
  return element("span", "", value).innerHTML;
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
    const content = renderDocument(documentState, { preview: true });
    previewValid = true;
    showNotice(entry.repair_required
      ? "This draft has invalid stored blocks. Add replacements and save manually to create a repair revision."
      : "");
    const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;self&apos;; img-src &apos;self&apos;; form-action &apos;none&apos;">' +
      '<link rel="stylesheet" href="/blocks.css"><link rel="stylesheet" href="/page-builder.css"><body class="preview-page"><article class="layout-' +
      layout + '"><h1>' + escaped(entry.title) + "</h1>" + content + "</article></body></html>";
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

function remember() {
  history.push({ document: structuredClone(documentState), layout });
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

function structure(operation, focusBlock) {
  inputGroup = undefined;
  remember();
  operation();
  draw();
  if (focusBlock) rows.get(focusBlock)?.focus();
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
    }));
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

function draw() {
  rows = new WeakMap();
  sections.replaceChildren(renderGroup(documentState.blocks));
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
undo.addEventListener("click", () => {
  const prior = history.pop();
  if (!prior) return;
  inputGroup = undefined;
  documentState = prior.document;
  layoutControl.value = layout = prior.layout;
  undo.disabled = !history.length;
  draw();
  picture();
  schedule();
});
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
