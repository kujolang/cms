const byId = id => document.getElementById(id);
const unlock = byId("unlock");
const filters = byId("filters");
const notice = byId("notice");
const workspace = byId("workspace");
const reportPanel = byId("report");
const previous = byId("previous");
const next = byId("next");
const size = 25;
let token, report, applied, inFlight, offset = 0;

function lock() {
  inFlight?.abort();
  inFlight = undefined;
  token = report = applied = undefined;
  filters.reset();
  filters.elements.fill_days.disabled = false;
  byId("bearer").value = "";
  byId("rows").replaceChildren();
  for (const id of ["total", "date-range", "page-range"]) byId(id).textContent = "";
  reportPanel.hidden = workspace.hidden = true;
  unlock.hidden = false;
  byId("bearer").focus();
}

function present(result) {
  const rows = byId("rows");
  byId("total").textContent = result.total.toLocaleString();
  byId("date-range").textContent = `${result.from} to ${result.to} · retained from ${result.available_from}`;
  byId("group-label").textContent = filters.elements.group.querySelector(`option[value="${result.group}"]`).textContent;
  byId("page-range").textContent = result.rows.length ? `Rows ${offset + 1}–${offset + result.rows.length}` : "No events match the selected filters.";
  const maximum = Math.max(1, ...result.rows.map(row => row.count));
  rows.replaceChildren(...result.rows.map(row => {
    const tr = document.createElement("tr");
    const label = document.createElement("th");
    label.scope = "row";
    label.textContent = row.value || "Unspecified";
    const count = document.createElement("td");
    count.textContent = row.count.toLocaleString();
    const comparison = document.createElement("td");
    const meter = document.createElement("meter");
    meter.max = maximum;
    meter.value = row.count;
    meter.setAttribute("aria-hidden", "true");
    comparison.append(meter);
    tr.append(label, count, comparison);
    return tr;
  }));
  previous.disabled = offset === 0;
  next.disabled = result.next_offset === undefined;
  byId("export").disabled = result.rows.length === 0;
  reportPanel.hidden = false;
}

async function load(query, pageOffset = 0) {
  if (!token) return;
  inFlight?.abort();
  const controller = new AbortController();
  inFlight = controller;
  notice.textContent = "Loading report…";
  try {
    const parameters = new URLSearchParams(query);
    parameters.set("limit", size);
    parameters.set("offset", pageOffset);
    const response = await fetch("/v1/report/breakdown?" + parameters, {
      signal: controller.signal, credentials: "omit", redirect: "error",
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    });
    const result = await response.json();
    if (controller.signal.aborted) return;
    if (response.status === 401) {
      lock();
      notice.textContent = "Enter a valid reporting bearer.";
      return;
    }
    if (!response.ok) throw new Error(result.error ?? "The report could not be loaded.");
    report = result;
    offset = pageOffset;
    applied = query;
    present(result);
    unlock.hidden = true;
    workspace.hidden = false;
    notice.textContent = "Report loaded.";
  } catch (error) {
    if (!controller.signal.aborted) notice.textContent = error.message;
  } finally {
    if (controller === inFlight) inFlight = undefined;
  }
}

unlock.addEventListener("submit", event => {
  event.preventDefault();
  token = byId("bearer").value.trim();
  byId("bearer").value = "";
  load(new URLSearchParams());
});
filters.addEventListener("submit", event => {
  event.preventDefault();
  const query = new URLSearchParams();
  for (const [key, value] of new FormData(filters)) if (value.trim()) query.set(key, value.trim());
  load(query);
});
filters.elements.group.addEventListener("change", () => {
  const checkbox = filters.elements.fill_days;
  checkbox.disabled = filters.elements.group.value !== "day";
  if (checkbox.disabled) checkbox.checked = false;
});
previous.addEventListener("click", () => load(applied, Math.max(0, offset - size)));
next.addEventListener("click", () => load(applied, report.next_offset));
byId("lock").addEventListener("click", () => { lock(); notice.textContent = "Reports locked."; });
byId("export").addEventListener("click", () => {
  const csvValue = value => {
    const text = String(value);
    return '"' + (/^[=+\-@\t\r]/u.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
  };
  const csv = [report.group + ",count", ...report.rows.map(row => csvValue(row.value) + "," + row.count)].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "kujo-analytics-" + report.group + "-" + report.from + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
