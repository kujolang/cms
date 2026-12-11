import { renderDocument } from "/blocks.mjs";

const byId = id => document.getElementById(id);
const sections = byId("sections");
const preview = byId("preview");
const seeds = {
  heading: { type: "heading", level: 2, text: "New section" },
  text: { type: "text", text: "Add your text." },
  image: { type: "image", src: "/media/example.webp", alt: "" },
  feature: { type: "feature", title: "Featured section", text: "Add your introduction." },
  columns: { type: "columns", columns: [[{ type: "text", text: "Left column" }], [{ type: "text", text: "Right column" }]] },
};
let entry, documentState, history = [], dragged, saving = false, opening = false, timer, activeSession;
const status = value => { byId("status").textContent = value; };

async function api(id, value, session = activeSession) {
  const action = value ? "POST" : "GET";
  const request = await fetch("/v1/drafts/" + id, {
    method: action, credentials: "omit", redirect: "error",
    headers: { Authorization: "Bearer " + session, ...(value && { "Content-Type": "application/json" }) },
    ...(value && { body: JSON.stringify(value) }),
  });
  const result = await request.json();
  if (!request.ok) throw new Error(result.error || "Page operation failed.");
  return result;
}

function picture() {
  const mode = byId("layout").value;
  const content = renderDocument(documentState, { preview: true });
  preview.width = Number(byId("viewport").value);
  preview.srcdoc = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;self&apos;; img-src &apos;self&apos;; form-action &apos;none&apos;">' +
    '<link rel="stylesheet" href="/blocks.css"><link rel="stylesheet" href="/page-builder.css"><article class="layout-' +
    mode + '">' + content + "</article>";
}

function remember() {
  history.push({ document: structuredClone(documentState), layout: byId("layout").value });
  history = history.slice(-30);
  byId("undo").disabled = false;
}
function schedule() {
  clearTimeout(timer);
  if (byId("autosave").checked && !entry?.repair_required) timer = setTimeout(save, 900);
}

function update(operation) {
  remember();
  operation();
  try { picture(); }
  catch (error) {
    const previous = history.pop();
    documentState = previous.document;
    byId("layout").value = previous.layout;
    byId("undo").disabled = !history.length;
    status(error.message);
    return;
  }
  draw();
  schedule();
}
function move(from, to) {
  if (!Number.isInteger(from) || from === to || to < 0 || to >= documentState.blocks.length) return;
  update(() => { const [block] = documentState.blocks.splice(from, 1); documentState.blocks.splice(to, 0, block); });
}
function button(title, action) {
  const result = document.createElement("button");
  result.type = "button";
  result.textContent = title;
  result.addEventListener("click", action);
  return result;
}
function draw() {
  sections.replaceChildren();
  documentState.blocks.forEach((item, index) => {
    const row = document.createElement("li");
    row.draggable = true;
    const label = document.createElement("label");
    const text = document.createElement("textarea");
    text.rows = 4;
    label.append("Section " + (index + 1) + " · " + item.type + " ", text);
    text.value = JSON.stringify(item, null, 2);
    row.append(label,
      button("Update section", () => {
        try {
          const block = JSON.parse(text.value);
          update(() => { documentState.blocks[index] = block; });
        } catch (error) { status(error.message); }
      }),
      button("Move up", () => move(index, index - 1)),
      button("Move down", () => move(index, index + 1)),
      button("Remove", () => update(() => { documentState.blocks.splice(index, 1); })),
    );
    row.addEventListener("dragstart", event => {
      dragged = index;
      event.dataTransfer.setData("text/plain", String(index));
      event.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragend", () => { dragged = undefined; });
    row.addEventListener("dragover", event => event.preventDefault());
    row.addEventListener("drop", event => { event.preventDefault(); move(dragged, index); dragged = undefined; });
    sections.append(row);
  });
}
async function save() {
  if (saving || opening || !entry) return;
  saving = true;
  byId("save").disabled = true;
  const draft = entry;
  const documentAtSave = structuredClone(documentState);
  const layout = byId("layout").value;
  try {
    const result = await api(draft.id, { document: documentAtSave, layout, revision: draft.revision });
    if (entry !== draft) return;
    entry = result;
    status(result.saved ? "Saved revision " + result.revision_id + "." : "Draft is current.");
  } catch (error) {
    status(error.message);
    byId("autosave").checked = false;
  } finally { saving = false; byId("save").disabled = false; }
  if (entry?.id === draft.id && (JSON.stringify(documentAtSave) !== JSON.stringify(documentState) || layout !== byId("layout").value)) schedule();
}

byId("open").addEventListener("submit", async event => {
  event.preventDefault();
  if (saving) { status("Wait for the current save."); return; }
  if (opening) return;
  opening = true;
  byId("workspace").inert = true;
  clearTimeout(timer);
  try {
    const session = byId("session").value;
    entry = await api(Number(byId("draft").value), null, session);
    activeSession = session;
    byId("session").value = "";
    history = [];
    documentState = entry.document;
    byId("layout").value = entry.layout;
    byId("title").textContent = entry.title;
    byId("workspace").hidden = false;
    byId("undo").disabled = true;
    picture();
    draw();
    if (entry.repair_required) {
      byId("autosave").checked = false;
      status("This draft has invalid blocks. Add replacement sections and save manually to repair it.");
    } else status("Editing a private draft.");
  } catch (error) { status(error.message); schedule(); }
  finally { opening = false; byId("workspace").inert = false; }
});
byId("add").addEventListener("click", () => update(() => { documentState.blocks.push(structuredClone(seeds[byId("starter").value])); }));
byId("undo").addEventListener("click", () => {
  const prior = history.pop();
  if (!prior) return;
  documentState = prior.document;
  byId("layout").value = prior.layout;
  byId("undo").disabled = !history.length;
  picture();
  draw();
  schedule();
});
byId("layout").addEventListener("change", () => { picture(); schedule(); });
byId("viewport").addEventListener("change", picture);
byId("save").addEventListener("click", save);
byId("autosave").addEventListener("change", schedule);
