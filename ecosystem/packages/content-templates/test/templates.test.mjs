import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { inspectTemplate, InvalidTemplate, prepareTemplate } from "../src/templates.mjs";
import { createTemplateServer } from "../src/server.mjs";

const example = async (file) => JSON.parse(await readFile(new URL("../examples/" + file, import.meta.url), "utf8"));
const definition = await example("launch-page.template.json");
const inputs = await example("launch-inputs.json");
const prepare = (override = {}, vars = inputs, slug = "release-desk") => prepareTemplate({ ...definition, ...override }, vars, slug);

test("renders portable heading/text blocks, prose, and typed field defaults into a draft", () => {
  const entry = prepare();
  assert.equal(entry.status, "draft");
  assert.equal(entry.content_type_key, "page");
  assert.equal(entry.title, "Introducing Harbor Release Desk");
  assert.match(entry.body, /## Try edition 2/u);
  assert.deepEqual(entry.meta.template, { key: "launch-page", version: "1.0.0" });
  assert.deepEqual(entry.meta.custom_fields, { audience: "developers", edition: 2, preview: false });
  assert.equal(entry.meta.blocks.schema, "kujo.cms.blocks/v1");
  assert.deepEqual(entry.meta.blocks.blocks.at(2), { type: "heading", level: 2, text: "Try edition 2" });
});

test("operator can inspect a template's required fields, typed defaults and choices without preparing a draft", () => {
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const file = fileURLToPath(new URL("../examples/launch-page.template.json", import.meta.url));
  const overview = JSON.parse(execFileSync(process.execPath, [cli, "inspect", file], { encoding: "utf8" }));
  assert.equal(overview.version, definition.version);
  assert.equal(overview.inputs.find(item => item.key === "product").required, true);
  assert.deepEqual(overview.inputs.find(item => item.key === "preview"),
    { key: "preview", type: "boolean", default: false, required: false });
  assert.deepEqual(overview.inputs.find(item => item.key === "audience").choices, definition.inputs.audience.choices);
  assert.throws(() => inspectTemplate({ ...definition, inputs: { invalid: { type: "boolean", default: "false" } } }), InvalidTemplate);
});

test("rejects invalid variables, ambiguous placeholders, writes and model keys", () => {
  for (const operation of [
    () => prepare({}, {}), () => prepare({}, { ...inputs, edition: "2" }),
    () => prepare({}, { ...inputs, audience: "everyone" }),
    () => prepare({}, { ...inputs, ignore: true }), () => prepare({ status: "published" }),
    () => prepare({ title: "{{undeclared}}" }), () => prepare({ title: "{{ product }}" }),
    () => prepare({ field_defaults: JSON.parse('{"__proto__":true}') }),
    () => prepare({ field_defaults: { blocks: [] } }),
    () => prepare({}, inputs, "bad--slug"),
  ]) assert.throws(operation, InvalidTemplate);
});

test("expands input once and escapes fallback Markdown text", () => {
  const output = prepare({}, { ...inputs, product: "{{edition}} <Launch>" });
  assert.equal(output.title, "Introducing {{edition}} <Launch>");
  assert.match(output.meta.blocks.blocks[1].text, /\{\{edition\}\} <Launch>/u);
  assert.match(output.body, /\\<Launch\\>/u);
});

test("preview connector requires server credential and has bounded requests", async (t) => {
  const bearer = randomBytes(32).toString("hex");
  const server = createTemplateServer({ bearer });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port + "/v1/preview";
  const run = (data, headers = {}) => fetch(url, {
    method: "POST", body: JSON.stringify(data),
    headers: { authorization: "Bearer " + bearer, "content-type": "application/json", ...headers },
  });
  assert.equal((await run({ definition, inputs, slug: "release-desk" }, { authorization: "" })).status, 401);
  assert.equal((await run({ definition, inputs, slug: "release-desk" }, { origin: "https://web.test" })).status, 401);
  const preview = await (await run({ definition, inputs, slug: "release-desk" })).json();
  assert.equal(preview.entry.status, "draft");
  assert.equal((await run({ definition, inputs: { product: "x".repeat(128 * 1024) }, slug: "release-desk" })).status, 413);
});
