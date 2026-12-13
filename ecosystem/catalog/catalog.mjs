import { filterCatalog, parseCatalog } from "./model.mjs";

const status = document.querySelector("#status");
const form = document.querySelector("form");
const list = document.querySelector("#packages");

function element(tag, content) {
  const node = document.createElement(tag);
  if (content) node.textContent = content;
  return node;
}

function packageRow(entry) {
  const row = element("li");
  if (entry.screenshot_url) {
    const image = element("img");
    image.src = entry.screenshot_url;
    image.alt = `${entry.name} preview`;
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    row.classList.add("has-image");
    row.append(image);
  }
  const details = element("div");
  details.append(element("h2", entry.name));
  details.append(element("p", `${entry.category} · ${entry.kind} · ${entry.version}`));
  details.append(element("p", entry.description));
  details.append(element("p", `CMS ${entry.cms_compatibility} · Updated ${entry.updated_at} · ${entry.verification === "verified" ? "Verified" : "Verification pending"}`));
  if (entry.dependencies.length) details.append(element("p", `Dependencies: ${entry.dependencies.join(", ")}`));
  if (entry.sha256) details.append(element("p", `SHA-256: ${entry.sha256}`));
  if (entry.operator) {
    const operation = element("details");
    operation.className = "operation";
    operation.append(element("summary", "Operating details"));
    const { runtime, capabilities, abilities, connectors } = entry.operator;
    operation.append(element("p", `${runtime} runtime · ${abilities} declared abilities · ${connectors} declared connectors`));
    if (capabilities.length) operation.append(element("p", `Capabilities: ${capabilities.join(", ")}`));
    operation.append(element("code", `bash scripts/cms-extensions.sh plugin:inspect ${entry.key}`));
    details.append(operation);
  }
  const links = element("nav");
  links.setAttribute("aria-label", `${entry.name} resources`);
  for (const [field, label] of [["documentation_url", "Documentation"], ["source_url", "Source"], ["demo_url", "Demo"], ["artifact_url", "Download ZIP"]]) {
    if (!entry[field]) continue;
    const link = element("a", label);
    link.href = entry[field];
    link.rel = "noreferrer";
    links.append(link);
  }
  if (links.childElementCount) details.append(links);
  row.append(details);
  return row;
}

try {
  const url = new URL("./catalog.json", import.meta.url);
  const response = await fetch(url);
  if (!response.ok) throw new Error("Catalog is unavailable");
  const entries = parseCatalog(await response.json(), url);
  for (const category of [...new Set(entries.map(entry => entry.category))].sort()) {
    form.elements.category.add(new Option(category, category));
  }
  function render() {
    const matches = filterCatalog(entries, Object.fromEntries(new FormData(form)));
    list.replaceChildren(...matches.map(packageRow));
    status.textContent = matches.length ? `${matches.length} ${matches.length === 1 ? "extension" : "extensions"}` : "No matching extensions.";
  }
  form.addEventListener("input", render);
  form.addEventListener("submit", event => event.preventDefault());
  render();
} catch {
  status.textContent = "The extension catalog is unavailable. Reload to try again.";
}
