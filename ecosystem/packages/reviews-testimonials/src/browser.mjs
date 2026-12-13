const notice = document.getElementById("notice");
const form = document.getElementById("review");

function element(tag, text, options = {}) {
  const result = Object.assign(document.createElement(tag), options);
  if (text) result.textContent = text;
  return result;
}

function label(text, input) {
  const wrapper = element("label", input.type === "checkbox" ? "" : text);
  wrapper.append(input);
  if (input.type === "checkbox") {
    wrapper.className = "check";
    wrapper.append(text);
  }
  return wrapper;
}

function choose(options, value) {
  const select = element("select");
  for (const item of options) select.append(element("option", item, { value: item }));
  select.value = value;
  return select;
}

function button(text, action) {
  const target = element("button", text, { type: "button" });
  target.addEventListener("click", async () => {
    target.disabled = true;
    try { await action(); }
    catch (error) { if (error.name !== "AbortError") notice.textContent = error.message; }
    finally { target.disabled = false; }
  });
  return target;
}

async function request(path, { bearer = "", body, signal } = {}) {
  const headers = bearer ? { authorization: "Bearer " + bearer } : {};
  if (body) headers["content-type"] = "application/json";
  try {
    const response = await fetch(path, { method: body ? "POST" : "GET", headers, signal, body: body ? JSON.stringify(body) : undefined });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Request failed.");
    return result;
  } finally { signal?.throwIfAborted(); }
}

if (form) {
  const submit = form.querySelector("[type=submit]");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const value = Object.fromEntries(new FormData(form));
      await request("/v1" + location.pathname, {
        body: { ...value, rating: Number(value.rating), publishConsent: value.publishConsent === "on", testimonialConsent: value.testimonialConsent === "on" },
      });
      form.reset();
      notice.textContent = "Review received for moderation.";
    } catch (error) { if (error.name !== "AbortError") notice.textContent = error.message; }
    finally { submit.disabled = false; }
  });
  submit.disabled = false;
}

if (document.getElementById("unlock")) {
  const credential = document.getElementById("credential");
  const workspace = document.getElementById("workspace");
  let session;
  const unlock = document.getElementById("unlock");
  document.getElementById("lock").addEventListener("click", () => {
    session?.abort();
    session = undefined;
    credential.value = "";
    workspace.replaceChildren();
    notice.textContent = "Workspace locked.";
  });
  unlock.addEventListener("click", async () => {
    unlock.disabled = true;
    session?.abort();
    workspace.replaceChildren();
    const controller = new AbortController();
    session = controller;
    const bearer = credential.value.trim();
    credential.value = "";
    const operator = (path, body) => request("/v1/admin/" + path, { bearer, body, signal: controller.signal });
    try {
      const initial = await operator("collections");
      buildCollections(operator, initial.items, workspace);
      buildInbox(operator, workspace);
      notice.textContent = "Workspace open.";
    } catch (error) { if (error.name !== "AbortError") notice.textContent = error.message; }
    finally { unlock.disabled = false; }
  });
}

function buildCollections(operator, initial, workspace) {
  const box = element("section");
  const key = element("input", "", { maxLength: 48 });
  const name = element("input", "", { maxLength: 120 });
  const list = element("ul");
  function addLink(item) {
    const row = element("li");
    const picker = element("details");
    const palette = choose(["paper", "ink", "sand"], item.appearance?.palette ?? "paper");
    const layout = choose(["grid", "stacked"], item.appearance?.layout ?? "grid");
    let styleRevision = item.appearance_revision ?? 0;
    picker.append(element("summary", "Collection styles"), label("Palette", palette), label("Layout", layout),
      button("Save collection styles", async () => {
        const updated = await operator("collections/" + encodeURIComponent(item.key) + "/appearance", {
          expected_revision: styleRevision, palette: palette.value, layout: layout.value,
        });
        styleRevision = updated.appearance_revision;
        notice.textContent = "Collection styles saved.";
      }));
    row.append(element("a", item.label, { href: "/reviews/" + encodeURIComponent(item.key) }), picker);
    list.append(row);
  }
  for (const item of initial) addLink(item);
  box.append(element("h2", "Collections"), list, label("Collection key", key), label("Collection label", name),
    button("Create collection", async () => {
      addLink(await operator("collections", { key: key.value, label: name.value }));
      key.value = name.value = "";
      notice.textContent = "Collection created.";
    }));
  workspace.append(box);
}

function buildInbox(operator, workspace) {
  const panel = element("section");
  const statuses = ["pending", "approved", "rejected", "spam"];
  const filter = choose(["", ...statuses], "pending");
  filter.options[0].textContent = "All";
  const results = element("div");
  let generation = 0;
  let offset = 0;
  filter.addEventListener("change", () => {
    generation += 1;
    offset = 0;
    results.replaceChildren();
  });
  async function load(page = 0) {
    const requested = ++generation;
    const query = new URLSearchParams({ status: filter.value, offset: String(page) });
    let result;
    try { result = await operator("inbox?" + query); }
    catch (error) {
      if (requested === generation) throw error;
      return;
    }
    if (requested !== generation) return;
    offset = page;
    const { items, next_offset, truncated } = result;
    results.replaceChildren();
    if (!items.length) results.append(element("p", "No reviews match."));
    for (const item of items) {
      const article = element("article");
      const status = choose(statuses, item.status);
      const testimonial = element("input", "", { type: "checkbox", checked: item.testimonial, disabled: !item.testimonial_consent });
      article.append(element("h2", item.title), element("p", item.body),
        element("p", `${item.author} · ${item.rating} out of 5${item.verified ? " · Verified via " + item.issuer : ""}`),
        label("Moderation status", status), label("Feature in testimonial collection", testimonial),
        button("Save moderation", async () => {
          await operator("inbox/" + item.id, { status: status.value, testimonial: testimonial.checked, expected_revision: item.revision });
          notice.textContent = "Moderation saved.";
          await load(offset);
        }));
      results.append(article);
    }
    if (offset > 0) results.append(button("Previous page", () => load(Math.max(0, offset - 25))));
    if (next_offset !== null) results.append(button("Next page", () => load(next_offset)));
    if (truncated) results.append(element("p", "Refine the filters to see more reviews."));
  }
  panel.append(element("h2", "Review inbox"), label("Status", filter), button("Load reviews", () => load()), results);
  workspace.append(panel);
}
