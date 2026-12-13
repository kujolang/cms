const form = document.querySelector("#open");
const close = document.querySelector("#close");
const status = document.querySelector("#status");
const workspace = document.querySelector("#workspace");
const nav = document.querySelector("#assignments");
const panel = document.querySelector("#assignment");
let session;
let selection;

function node(tag, content) {
  const child = document.createElement(tag);
  if (content !== undefined) child.textContent = String(content);
  return child;
}
function section(label) {
  const element = node("section");
  element.append(node("h3", label));
  panel.append(element);
  return element;
}
async function api(path, body) {
  const current = session;
  if (!current) return null;
  const response = await fetch("/v1/admin/" + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer " + current.bearer, ...(body && { "content-type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
    signal: current.controller.signal,
  });
  const data = await response.json();
  if (session !== current) return null;
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

async function show(key, registrations) {
  const selected = Symbol(key);
  selection = selected;
  panel.replaceChildren(node("p", "Loading assignment…"));
  try {
    const resource = "assignments/" + key;
    const [detail, evidence] = await Promise.all([api(resource), api(resource + "/evidence")]);
    if (selection !== selected || !detail || !evidence) return;
    for (const button of nav.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.key === key));
    const agent = registrations.find((item) => item.key === detail.agent);
    panel.replaceChildren(node("h2", detail.label), node("p", agent.name + " · " + agent.runtime + " · CMS entry " + detail.entry_id));
    const capabilities = section("Capabilities");
    const list = node("ul");
    for (const item of detail.capabilities) {
      list.append(node("li", item.name + " · " + (item.enabled ? ("v" + item.version + (item.requires_approval ? " · approval required" : "")) : "unavailable")));
    }
    if (!list.childElementCount) list.append(node("li", "No linked capabilities."));
    capabilities.append(list);

    const receipts = section("Execution evidence");
    const records = node("ul");
    for (const item of evidence.items) {
      const row = node("li");
      row.append(node("strong", item.source + " · " + item.status), node("p", item.id));
      if (item.updated_at) row.append(node("p", item.updated_at));
      if (item.sha256) row.append(node("code", "SHA-256 " + item.sha256));
      if (item.dispatch_run_id) row.append(node("p", "Dispatch " + item.dispatch_run_id));
      records.append(row);
    }
    if (!records.childElementCount) records.append(node("li", "No evidence linked to this assignment."));
    receipts.append(records);

    if (detail.capabilities.some((item) => item.name === "plugin-automation/automation-summary" && item.enabled)) {
      const automation = section("Automation");
      const load = node("button", "Read Automation status");
      load.type = "button";
      const result = node("p");
      automation.append(load, result);
      load.addEventListener("click", async () => {
        load.disabled = true;
        result.textContent = "Loading…";
        try {
          const current = await api(resource + "/automation");
          if (selection !== selected || !current) return;
          const c = current.counts;
          result.textContent = c.queued + " queued · " + c.pending_approval + " awaiting approval · " + c.completed + " completed · " + c.failed + " failed";
          automation.append(node("p", "CMS receipt " + current.receipt.id));
        } catch (error) { result.textContent = error.message; }
        finally { load.disabled = false; }
      });
    }
    if (detail.approvals.length) {
      const approval = section("Linked CMS approvals");
      for (const link of detail.approvals) {
        const card = node("div");
        const result = node("p");
        card.append(node("h4", link.ability), node("p", link.review), node("code", link.invocation_id), result);
        if (detail.may_approve) {
          const approve = node("button", "Issue CMS approval");
          approve.type = "button";
          card.append(approve);
          approve.addEventListener("click", async () => {
            approve.disabled = true;
            try {
              const value = await api(resource + "/approvals", { invocation_id: link.invocation_id, decision: "approve" });
              if (selection !== selected || !value) return;
              result.textContent = "Issued by CMS until " + new Date(value.expires_at_ms).toLocaleTimeString();
              card.append(node("code", value.approval_id));
            } catch (error) {
              result.textContent = error.message;
              approve.disabled = false;
            }
          });
        }
        approval.append(card);
      }
    }
  } catch (error) {
    if (selection === selected) panel.replaceChildren(node("p", error.message));
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  session?.controller.abort();
  const current = { bearer: form.elements.session.value.trim(), controller: new AbortController() };
  session = current;
  form.reset();
  status.textContent = "Loading assignments…";
  try {
    const result = await api("assignments");
    if (!result) return;
    form.hidden = true;
    close.hidden = false;
    workspace.hidden = false;
    status.textContent = result.assignments.length ? "" : "No assignments are registered for this CMS account.";
    for (const item of result.assignments) {
      const entry = node("button", item.label);
      entry.type = "button";
      entry.dataset.key = item.key;
      entry.setAttribute("aria-pressed", "false");
      entry.addEventListener("click", () => void show(item.key, result.agents));
      nav.append(entry);
    }
    if (result.assignments.length) void show(result.assignments[0].key, result.agents);
  } catch (error) {
    if (session === current) {
      session = undefined;
      status.textContent = error.message;
    }
  } finally { button.disabled = false; }
});

close.addEventListener("click", () => {
  session?.controller.abort();
  session = undefined;
  selection = undefined;
  panel.replaceChildren();
  nav.replaceChildren();
  form.hidden = false;
  workspace.hidden = true;
  close.hidden = true;
  status.textContent = "";
  form.elements.session.focus();
});
