const status = new Set(["open", "reviewed", "resolved"]);
const schema = "kujo.cms.accessibility/v1";
const codes = new Set(["image-alt", "heading-level", "control-name", "contrast"]);
const safe = /^[a-z0-9_-]{1,72}$/u;
const messages = {
  "image-alt": "Supply an informative alt value or an empty alt for a decorative image.",
  "heading-level": "Review heading order and whether a level was skipped.",
  "control-name": "Give this control an associated visible name.",
  "contrast": "Adjust text or background color to increase the contrast ratio.",
};

function luminance(rgb) {
  const linear = rgb.map(value => {
    const color = value / 255;
    return color <= 0.04045 ? color / 12.92 : ((color + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
const validColor = rgb => Array.isArray(rgb) && rgb.length === 3 &&
  rgb.every(value => Number.isFinite(value) && value >= 0 && value <= 255);

export function contrastRatio(text, background) {
  if (!validColor(text) || !validColor(background)) throw new TypeError("Contrast requires two RGB triples");
  const [dark, light] = [luminance(text), luminance(background)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

function parsedColor(value) {
  const match = /^rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)(?:,\s*([0-9.]+))?\)$/u.exec(value);
  if (!match) return null;
  const channels = match.slice(1, 4).map(Number);
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  if (!validColor(channels) || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) return null;
  return { channels, alpha };
}
function backgroundFor(element, styleOf) {
  let current = element;
  let background = null;
  while (current) {
    const style = styleOf(current);
    if (Number(style.opacity) !== 1 || style.mixBlendMode !== "normal") return null;
    if (!background) {
      if (style.backgroundImage !== "none") return null;
      const color = parsedColor(style.backgroundColor);
      if (!color || (color.alpha > 0 && color.alpha < 1)) return null;
      if (color.alpha === 1) background = color.channels;
    }
    current = current.parentElement;
  }
  return background;
}

function hasNameContent(element) {
  return Boolean(element?.textContent?.trim() ||
    Array.from(element?.querySelectorAll?.("img[alt]") ?? []).some(image =>
      !image.closest?.("[hidden], [aria-hidden=true]") && image.getAttribute("alt").trim()));
}

export function auditDocument(document, { styleOf } = {}) {
  const page = new URL(document.URL);
  if (!["http:", "https:"].includes(page.protocol)) throw new TypeError("Audit a public HTTP or HTTPS document");
  const path = page.pathname;
  const findings = [];
  const measured = new Set();
  let unsupportedContrast = 0;
  function inspect(selector, callback) {
    const nodes = document.querySelectorAll(selector);
    for (let index = 0; index < Math.min(nodes.length, 1000); index += 1) {
      const element = nodes[index];
      if (element.closest?.("[hidden], [aria-hidden=true]")) continue;
      callback(element, index + 1);
    }
  }
  function report(code, selector, index, detail = {}) {
    findings.push({ key: `${code}-${selector.toLowerCase()}-${index}`, code,
      locator: `${selector} at position ${index}`, advice: messages[code], ...detail });
  }
  inspect("img", (image, index) => {
    if (!image.hasAttribute("alt") && image.getAttribute("role") !== "presentation") report("image-alt", "img", index);
  });
  let level = 0;
  inspect("h1,h2,h3,h4,h5,h6", (element, index) => {
    const next = Number(element.tagName[1]);
    if (next > level + 1) report("heading-level", element.tagName, index, { previous: level, level: next });
    level = next;
  });
  inspect("input:not([type=hidden]),textarea,select,button", (element, index) => {
    const refs = (element.getAttribute("aria-labelledby") ?? "").trim().split(/\s+/u).filter(Boolean);
    const reference = refs.some(id => hasNameContent(document.getElementById(id)));
    const labels = Array.from(element.labels ?? []).some(hasNameContent);
    const explicit = Boolean(element.getAttribute("aria-label")?.trim() || labels || reference);
    const defaultAction = ["submit", "reset"].includes(element.type) && !element.hasAttribute("value");
    const native = (element.tagName === "BUTTON" && hasNameContent(element)) ||
      (element.tagName === "INPUT" && (defaultAction ||
        (["button", "submit", "reset"].includes(element.type) && Boolean(element.value?.trim())) ||
        (element.type === "image" && Boolean(element.getAttribute("alt")?.trim()))));
    if (!explicit && !native) report("control-name", element.tagName, index);
  });
  if (styleOf) inspect("h1,h2,h3,h4,h5,h6,p,a,button,li,label", (element, index) => {
    if (!Array.from(element.childNodes ?? []).some(node => node.nodeType === 3 && node.textContent.trim())) return;
    const properties = styleOf(element);
    if (properties.visibility !== "visible" || properties.display === "none") return;
    if (measured.has(element)) return;
    measured.add(element);
    const text = parsedColor(properties.color);
    const background = backgroundFor(element, styleOf);
    if (!text || text.alpha !== 1 || !background) { unsupportedContrast += 1; return; }
    const size = Number.parseFloat(properties.fontSize);
    const bold = Number(properties.fontWeight) >= 700 || properties.fontWeight === "bold";
    const threshold = size >= 24 || (bold && size >= 18.667) ? 3 : 4.5;
    const ratio = contrastRatio(text.channels, background);
    if (ratio < threshold) report("contrast", element.tagName, index, { ratio: Number(ratio.toFixed(2)), threshold });
  });
  return { schema, groups: [{ path, findings }], unsupportedContrast };
}

export function updateReview(report, path, key, next) {
  if (report?.schema !== schema || !Array.isArray(report.groups) || typeof path !== "string" ||
      typeof key !== "string" || !safe.test(key) || !status.has(next)) throw new TypeError("Invalid remediation update");
  const group = report.groups.find(item => item.path === path);
  const finding = group?.findings?.find(item => item.key === key && codes.has(item.code));
  if (!finding) throw new Error("Finding is not in the report");
  return { ...report, groups: report.groups.map(item => item === group
    ? { ...item, findings: item.findings.map(issue => issue === finding ? { ...issue, status: next } : issue) }
    : item) };
}
