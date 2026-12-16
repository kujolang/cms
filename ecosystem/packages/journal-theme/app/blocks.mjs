export const schema = "kujo.cms.blocks/v1";
export const maxDocumentCharacters = 256_000;

export const pageDesign = Object.freeze({
  palette: Object.freeze(["paper", "sand", "forest", "ink"]),
  typeface: Object.freeze(["system", "serif"]),
  rhythm: Object.freeze(["compact", "comfortable", "spacious"]),
});

export const blockDesign = Object.freeze({
  surface: Object.freeze(["muted", "accent", "outlined"]),
  padding: Object.freeze(["compact", "comfortable", "spacious"]),
  alignment: Object.freeze(["start", "center", "end"]),
  corners: Object.freeze(["square", "soft", "round"]),
  width: Object.freeze(["narrow", "standard", "full"]),
  text_size: Object.freeze(["small", "large"]),
});

function design(value, choices, path) {
  if (value === undefined) return;
  record(value, Object.keys(choices), path);
  for (const [key, selection] of Object.entries(value)) {
    if (!choices[key].includes(selection)) fail(path + "." + key, "choose a supported design value");
  }
}

function classes(namespace, value = {}) {
  return Object.entries(value).map(([key, choice]) => namespace + "-" + key.replaceAll("_", "-") + "-" + choice).join(" ");
}

const allowedFields = {
  text: ["text"],
  heading: ["level", "text"],
  image: ["src", "alt", "caption", "width", "height"],
  gallery: ["images"],
  video: ["src", "label", "captions", "caption_language", "caption_label"],
  button: ["href", "label"],
  columns: ["columns"],
  quotation: ["text", "attribution", "cite"],
  list: ["ordered", "items"],
  table: ["caption", "headers", "rows", "row_headers"],
  accordion: ["items"],
  feature: ["title", "text", "image", "action", "heading_level"],
};

const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" };
const escape = value => value.replace(/[&<>"']/g, character => escapes[character]);

function fail(path, message) {
  throw new TypeError(`${path}: ${message}`);
}

function record(value, keys, path) {
  const prototype = value && typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if ((prototype !== Object.prototype && prototype !== null) || Object.keys(value).some(key => !keys.includes(key))) {
    fail(path, "invalid object or unsupported fields");
  }
}

function text(value, maximum, path, empty = false) {
  if (typeof value !== "string" || value.length > maximum || (!empty && !value.trim())) {
    fail(path, `expected text up to ${maximum} characters`);
  }
}

function array(value, minimum, maximum, path) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    fail(path, `expected ${minimum} to ${maximum} items`);
  }
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) fail(path + "[" + index + "]", "array item is missing");
  }
}

function url(value, path, extension) {
  text(value, 2048, path);
  if (/[\\\s\u0000-\u001f\u007f]/u.test(value) || value.startsWith("//")) fail(path, "unsafe URL");
  let parsed;
  try { parsed = new URL(value, "https://blocks.invalid"); }
  catch { fail(path, "invalid URL"); }
  if ((!value.startsWith("/") && !value.startsWith("https://")) || parsed.protocol !== "https:" || parsed.username || parsed.password) {
    fail(path, "expected a site-relative or HTTPS URL");
  }
  if (extension && !extension.test(parsed.pathname)) fail(path, "unsupported media file type");
}

function optionalText(value, maximum, path) {
  if (value !== undefined) text(value, maximum, path, true);
}

function image(value, path) {
  record(value, allowedFields.image, path);
  url(value.src, `${path}.src`);
  text(value.alt, 500, `${path}.alt`, true);
  optionalText(value.caption, 1000, `${path}.caption`);
  if (value.width !== undefined || value.height !== undefined) {
    for (const dimension of ["width", "height"]) {
      if (!Number.isInteger(value[dimension]) || value[dimension] < 1 || value[dimension] > 8192) {
        fail(`${path}.${dimension}`, "expected both image dimensions between 1 and 8192");
      }
    }
  }
}

function button(value, path) {
  record(value, allowedFields.button, path);
  url(value.href, `${path}.href`);
  text(value.label, 120, `${path}.label`);
}

export function validateDocument(document) {
  record(document, ["schema", "blocks", "appearance"], "document");
  design(document.appearance, pageDesign, "document.appearance");
  if (document.schema !== schema) fail("document.schema", "unsupported block schema");
  let blockCount = 0;
  function visit(blocks, path, depth) {
    if (depth > 4) fail(path, "nested sections exceed four levels");
    array(blocks, 0, 60, path);
    for (const [index, block] of blocks.entries()) {
      const at = `${path}[${index}]`;
      if (++blockCount > 150) fail(at, "document exceeds 150 blocks");
      if (typeof block?.type !== "string" || !Object.hasOwn(allowedFields, block.type)) fail(at, "unsupported block type");
      record(block, ["type", "style", ...allowedFields[block.type]], at);
      const { type, style, ...fields } = block;
      design(style, blockDesign, at + ".style");
      switch (type) {
        case "text":
        case "quotation":
          text(fields.text, 8000, `${at}.text`);
          optionalText(fields.attribution, 200, `${at}.attribution`);
          if (fields.cite !== undefined) url(fields.cite, `${at}.cite`);
          break;
        case "heading":
          if (![2, 3, 4, 5, 6].includes(fields.level)) fail(at, "heading level must be between 2 and 6");
          text(fields.text, 300, `${at}.text`);
          break;
        case "image":
          image(fields, at);
          break;
        case "gallery":
          array(fields.images, 1, 16, at);
          for (const [i, item] of fields.images.entries()) image(item, `${at}.images[${i}]`);
          break;
        case "video":
          url(fields.src, `${at}.src`, /\.(mp4|webm)$/i);
          url(fields.captions, `${at}.captions`, /\.vtt$/i);
          text(fields.label, 300, `${at}.label`);
          if (fields.caption_language !== undefined && (typeof fields.caption_language !== "string" ||
              !/^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,3}$/iu.test(fields.caption_language))) fail(`${at}.caption_language`, "expected a language tag");
          if (fields.caption_language !== undefined || fields.caption_label !== undefined) text(fields.caption_label, 80, `${at}.caption_label`);
          break;
        case "button":
          button(fields, at);
          break;
        case "list":
          if (typeof fields.ordered !== "boolean") fail(`${at}.ordered`, "expected a boolean");
          array(fields.items, 1, 40, `${at}.items`);
          fields.items.forEach((item, index) => text(item, 1000, `${at}.items[${index}]`));
          break;
        case "columns":
          array(fields.columns, 2, 4, at);
          for (const [i, column] of fields.columns.entries()) visit(column, `${at}.columns[${i}]`, depth + 1);
          break;
        case "table":
          text(fields.caption, 300, `${at}.caption`);
          array(fields.headers, 1, 10, at);
          array(fields.rows, 1, 30, at);
          if (fields.row_headers !== undefined && typeof fields.row_headers !== "boolean") fail(`${at}.row_headers`, "expected a boolean");
          for (const row of [fields.headers, ...fields.rows]) {
            array(row, fields.headers.length, fields.headers.length, at);
            for (const [column, cell] of row.entries()) text(cell, 1000, at, !fields.row_headers || column !== 0);
          }
          break;
        case "accordion":
          array(fields.items, 1, 12, at);
          for (const [i, item] of fields.items.entries()) {
            const itemPath = `${at}.items[${i}]`;
            record(item, ["label", "blocks"], itemPath);
            text(item.label, 200, `${itemPath}.label`);
            visit(item.blocks, `${itemPath}.blocks`, depth + 1);
          }
          break;
        case "feature":
          text(fields.title, 300, `${at}.title`);
          if (fields.heading_level !== undefined && ![2, 3, 4, 5, 6].includes(fields.heading_level)) fail(`${at}.heading_level`, "expected a heading level between 2 and 6");
          text(fields.text, 4000, `${at}.text`);
          if (fields.image !== undefined) image(fields.image, `${at}.image`);
          if (fields.action !== undefined) button(fields.action, `${at}.action`);
          break;
      }
    }
  }
  visit(document.blocks, "document.blocks", 1);
  if (JSON.stringify(document).length > maxDocumentCharacters) fail("document", "document exceeds 256,000 characters");
  return document;
}

const managedImage = /^\/media\/[a-f0-9]{32}\.(png|jpe?g|gif|webp)$/u;
const imageHtml = (block, preview) => {
  if (preview && !managedImage.test(block.src)) return paragraph("Image preview unavailable" + (block.alt ? " · " + block.alt : ""));
  return `<figure><img${block.width ? ` width="${block.width}" height="${block.height}"` : ""} loading="lazy" decoding="async" src="${escape(block.src)}" alt="${escape(block.alt)}">${block.caption ? `<figcaption>${escape(block.caption)}</figcaption>` : ""}</figure>`;
};
const buttonHtml = (block, preview) => preview
  ? `<span class="kujo-block-action">${escape(block.label)}</span>`
  : `<a class="kujo-block-action" href="${escape(block.href)}">${escape(block.label)}</a>`;
const paragraph = value => `<p>${escape(value)}</p>`;

function renderBlock(block, preview) {
  switch (block.type) {
    case "text": return paragraph(block.text);
    case "heading": return `<h${block.level}>${escape(block.text)}</h${block.level}>`;
    case "image": return imageHtml(block, preview);
    case "gallery": return `<div class="kujo-block-gallery">${block.images.map(image => imageHtml(image, preview)).join("")}</div>`;
    case "video":
      if (preview) return paragraph("Video preview unavailable · " + block.label);
      return `<video controls crossorigin="anonymous" preload="none" aria-label="${escape(block.label)}" src="${escape(block.src)}"><track kind="captions" srclang="${escape(block.caption_language ?? "en")}" label="${escape(block.caption_label ?? "English")}" src="${escape(block.captions)}" default></video>`;
    case "button": return buttonHtml(block, preview);
    case "quotation":
      return `<figure><blockquote${block.cite ? ` cite="${escape(block.cite)}"` : ""}>${paragraph(block.text)}</blockquote>${block.attribution ? `<figcaption>${escape(block.attribution)}</figcaption>` : ""}</figure>`;
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      return `<${tag}>${block.items.map(item => `<li>${escape(item)}</li>`).join("")}</${tag}>`;
    }
    case "columns":
      return `<div class="kujo-block-columns">${block.columns.map(column => `<div>${render(column, preview)}</div>`).join("")}</div>`;
    case "table":
      return `<div class="kujo-block-table"><table><caption>${escape(block.caption)}</caption><thead><tr>${block.headers.map(value => `<th scope="col">${escape(value)}</th>`).join("")}</tr></thead><tbody>${block.rows.map(row => `<tr>${row.map((value, column) => block.row_headers && column === 0 ? `<th scope="row">${escape(value)}</th>` : `<td>${escape(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    case "accordion":
      return block.items.map(item => `<details><summary>${escape(item.label)}</summary>${render(item.blocks, preview)}</details>`).join("");
    case "feature":
      return `<section><h${block.heading_level ?? 2}>${escape(block.title)}</h${block.heading_level ?? 2}>${paragraph(block.text)}${block.image ? imageHtml(block.image, preview) : ""}${block.action ? buttonHtml(block.action, preview) : ""}</section>`;
  }
}

function render(blocks, preview) {
  return blocks.map(block => {
    const html = renderBlock(block, preview);
    const names = classes("kujo-block", block.style);
    return names ? `<div class="kujo-styled-block ${names}">${html}</div>` : html;
  }).join("\n");
}

export function renderDocument(document, { preview = false, title } = {}) {
  validateDocument(document);
  const heading = title === undefined ? "" : `<h1>${escape(title)}</h1>`;
  const content = heading + render(document.blocks, preview);
  const names = classes("kujo-page", document.appearance);
  return names ? `<div class="kujo-designed-page ${names}">${content}</div>` : content;
}
