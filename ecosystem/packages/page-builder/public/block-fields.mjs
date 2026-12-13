const newImage = () => ({ src: "", alt: "" });
const newAction = () => ({ label: "Learn more", href: "/" });
export const blockTypes = {
  heading: { name: "Heading", icon: "H", create: () => ({ level: 2, text: "New section" }) },
  text: { name: "Text", icon: "¶", create: () => ({ text: "Add your text." }) },
  image: { name: "Image", icon: "▧", create: newImage },
  gallery: { name: "Gallery", icon: "▦", create: () => ({ images: [newImage()] }) },
  video: { name: "Video", icon: "▷", create: () => ({ src: "", label: "", captions: "" }) },
  button: { name: "Button", icon: "↗", create: newAction },
  list: { name: "List", icon: "≡", create: () => ({ ordered: false, items: ["List item"] }) },
  quotation: { name: "Quote", icon: "❝", create: () => ({ text: "Add a quote." }) },
  columns: { name: "Columns", icon: "◫", create: () => ({ columns: [[], []] }) },
  table: { name: "Table", icon: "⊞", create: () => ({ caption: "Table caption", headers: ["Column 1", "Column 2"], rows: [["", ""]] }) },
  accordion: { name: "Accordion", icon: "⌄", create: () => ({ items: [{ label: "Accordion item", blocks: [] }] }) },
  feature: { name: "Feature", icon: "✦", create: () => ({ title: "Featured section", text: "Add your introduction." }) },
};

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label, action, className) {
  const control = element("button", className, label);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
}

export function field(label, control) {
  const wrapper = element("label", "", label);
  wrapper.append(control);
  return wrapper;
}

export function blockFields(block, { edit, structure, nested }) {
  const fields = element("div", "fields");

  function input(object, key, label, { rows, max, optional, number, placeholder } = {}) {
    const control = element(rows ? "textarea" : "input");
    if (rows) control.rows = rows;
    if (number) {
      control.type = "number";
      control.min = 1;
      control.max = 8192;
    }
    if (max) control.maxLength = max;
    if (placeholder) control.placeholder = placeholder;
    control.value = object[key] ?? "";
    control.dataset.field = key;
    control.addEventListener("input", () => edit(control, () => {
      if (optional && control.value === "") delete object[key];
      else object[key] = number && control.value !== "" ? Number(control.value) : control.value;
    }));
    return field(label, control);
  }

  function checkbox(object, key, label) {
    const control = element("input");
    control.type = "checkbox";
    control.checked = object[key] === true;
    control.addEventListener("change", () => edit(control, () => { object[key] = control.checked; }));
    const wrapper = element("label", "check-field");
    wrapper.append(control, label);
    return wrapper;
  }

  function headingLevel(object, key, optional = false) {
    const control = element("select");
    for (const level of optional ? ["", 2, 3, 4, 5, 6] : [2, 3, 4, 5, 6]) {
      control.add(new Option(level === "" ? "Default (H2)" : "H" + level, level));
    }
    control.value = object[key] ?? "";
    control.addEventListener("change", () => edit(control, () => {
      if (control.value) object[key] = Number(control.value);
      else delete object[key];
    }));
    return field("Heading level", control);
  }

  function imageInputs(image) {
    const dimensions = element("div", "dimensions");
    const number = { optional: true, number: true };
    dimensions.append(input(image, "width", "Width (px)", number), input(image, "height", "Height (px)", number));
    return [
      input(image, "src", "Image URL", { max: 2048, placeholder: "/media/… or https://…" }),
      input(image, "alt", "Alt text", { max: 500, placeholder: "Leave blank for a decorative image" }),
      input(image, "caption", "Caption", { max: 1000, optional: true }), dimensions,
    ];
  }

  function actionInputs(action) {
    return [input(action, "label", "Button text", { max: 120 }),
      input(action, "href", "Link URL", { max: 2048, placeholder: "/about or https://…" })];
  }

  function group(title, content, action) {
    const box = element("div", "collection");
    const head = element("div", "collection-top");
    head.append(element("h3", "", title));
    if (action) head.append(action);
    box.append(head, ...content);
    return box;
  }

  function insertButton(label, items, create, max) {
    const add = button(label, () => structure(() => items.push(create())));
    add.disabled = items.length >= max;
    return add;
  }

  function removeButton(label, items, index, min) {
    const remove = button(label, () => structure(() => items.splice(index, 1)), "remove");
    remove.disabled = items.length <= min;
    return remove;
  }

  function optionalGroup(key, name, create, inputs) {
    if (block[key] === undefined) return button("Add " + name, () => structure(() => { block[key] = create(); }));
    return group(name, inputs(block[key]), button("Remove " + name, () => structure(() => { delete block[key]; }), "remove"));
  }

  switch (block.type) {
    case "heading":
      fields.append(input(block, "text", "Heading", { max: 300 }), headingLevel(block, "level"));
      break;
    case "text":
      fields.append(input(block, "text", "Text", { rows: 4, max: 8000 }));
      break;
    case "image":
      fields.append(...imageInputs(block));
      break;
    case "gallery":
      block.images.forEach((image, index) => fields.append(group("Image " + (index + 1), imageInputs(image),
        removeButton("Remove image", block.images, index, 1))));
      fields.append(insertButton("Add image", block.images, newImage, 16));
      break;
    case "video":
      fields.append(input(block, "src", "Video URL (.mp4 or .webm)", { max: 2048 }),
        input(block, "label", "Video title", { max: 300 }),
        input(block, "captions", "Captions URL (.vtt)", { max: 2048 }),
        input(block, "caption_language", "Caption language", { optional: true, placeholder: "en" }),
        input(block, "caption_label", "Caption label", { max: 80, optional: true, placeholder: "English" }));
      break;
    case "button":
      fields.append(...actionInputs(block));
      break;
    case "quotation":
      fields.append(input(block, "text", "Quote", { rows: 4, max: 8000 }),
        input(block, "attribution", "Attribution", { max: 200, optional: true }),
        input(block, "cite", "Source URL", { max: 2048, optional: true }));
      break;
    case "list":
      fields.append(checkbox(block, "ordered", "Numbered list"));
      block.items.forEach((_, index) => fields.append(group("Item " + (index + 1),
        [input(block.items, index, "Item text", { max: 1000 })], removeButton("Remove item", block.items, index, 1))));
      fields.append(insertButton("Add item", block.items, () => "List item", 40));
      break;
    case "columns":
      block.columns.forEach((column, index) => fields.append(group("Column " + (index + 1), [nested(column)],
        removeButton("Remove column", block.columns, index, 2))));
      fields.append(insertButton("Add column", block.columns, () => [], 4));
      break;
    case "accordion":
      block.items.forEach((item, index) => fields.append(group("Item " + (index + 1),
        [input(item, "label", "Item title", { max: 200 }), nested(item.blocks)],
        removeButton("Remove item", block.items, index, 1))));
      fields.append(insertButton("Add item", block.items, () => ({ label: "Accordion item", blocks: [] }), 12));
      break;
    case "table": {
      fields.append(input(block, "caption", "Table caption", { max: 300 }), checkbox(block, "row_headers", "First column contains row headings"));
      const headings = block.headers.map((_, index) => input(block.headers, index, "Column " + (index + 1) + " heading", { max: 1000 }));
      const actions = element("div", "collection-actions");
      const addColumn = button("Add column", () => structure(() => {
        block.headers.push("Column " + (block.headers.length + 1));
        block.rows.forEach(row => row.push(""));
      }));
      addColumn.disabled = block.headers.length >= 10;
      const removeColumn = button("Remove last column", () => structure(() => {
        block.headers.pop();
        block.rows.forEach(row => row.pop());
      }), "remove");
      removeColumn.disabled = block.headers.length <= 1;
      actions.append(addColumn, removeColumn);
      fields.append(group("Column headings", [...headings, actions]));
      block.rows.forEach((row, index) => fields.append(group("Row " + (index + 1),
        row.map((_, column) => input(row, column, "Column " + (column + 1), { max: 1000 })),
        removeButton("Remove row", block.rows, index, 1))));
      fields.append(insertButton("Add row", block.rows, () => block.headers.map(() => ""), 30));
      break;
    }
    case "feature":
      fields.append(input(block, "title", "Feature title", { max: 300 }), headingLevel(block, "heading_level", true),
        input(block, "text", "Description", { rows: 4, max: 4000 }),
        optionalGroup("image", "image", newImage, imageInputs),
        optionalGroup("action", "button", newAction, actionInputs));
      break;
  }
  return fields;
}
