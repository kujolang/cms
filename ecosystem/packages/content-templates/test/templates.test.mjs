import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createTemplateWorkflow } from "../src/cms.mjs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("integer inputs enforce reviewed inclusive limits", () => {
  const model = { ...definition.inputs, edition: { type: "integer", min: 1, max: 4, default: 1 } };
  assert.match(prepare({ inputs: model }, { ...inputs, edition: 4 }).body, /edition 4/u);
  assert.throws(() => prepare({ inputs: model }, { ...inputs, edition: 5 }), /variables.edition/u);
  assert.throws(() => inspectTemplate({ ...definition, inputs: { ...model, edition: { type: "integer", min: 5, max: 4 } } }), /ordered input/u);
});

test("text inputs support template-specific length ranges", () => {
  const model = { ...definition.inputs, product: { type: "text", min: 3, max: 5 } };
  assert.match(prepare({ inputs: model }, { ...inputs, product: "Tides" }).title, /Tides/u);
  assert.throws(() => prepare({ inputs: model }, { ...inputs, product: "A" }), /variables.product/u);
});

test("date inputs validate calendar dates and can become typed field defaults", () => {
  const model = { ...definition.inputs, release: { type: "date", default: "2024-02-29" } };
  const modified = { inputs: model, field_defaults: { date: "{{release}}" } };
  assert.equal(prepare(modified).meta.date, "2024-02-29");
  assert.throws(() => prepare(modified, { ...inputs, release: "2025-02-29" }), /variables.release/u);
});

test("sections can declare an equivalent heading level in blocks and prose", () => {
  const entry = prepare({ sections: [{ title: "Details", text: "Draft prose", heading_level: 4 }] });
  assert.match(entry.body, /^#### Details/u);
  assert.equal(entry.meta.blocks.blocks[0].level, 4);
  assert.throws(() => prepare({ sections: [{ title: "Details", text: "Draft prose", heading_level: 1 }] }), /heading_level/u);
});

test("typed conditional sections appear only on the matching input", () => {
  const sections = [...definition.sections, { title: "Private preview label", text: "Preview notes", when: { input: "preview", equals: true } }];
  assert.doesNotMatch(prepare({ sections }).body, /Preview notes/u);
  assert.match(prepare({ sections }, { ...inputs, preview: true }).body, /Preview notes/u);
  assert.throws(() => prepare({ sections: [sections.at(-1)] }), /at least one/u);
});

test("template inspection gives a direct error for non-file input", () => {
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const directory = fileURLToPath(new URL("../examples/", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [cli, "inspect", directory], { timeout: 3000, stdio: ["ignore", "pipe", "pipe"] }), /regular template/u);
});

test("expanded metadata defaults stay within the declared string boundary", () => {
  const raw = { ...definition, inputs: { ...definition.inputs, long: { type: "text", max: 512 } },
    field_defaults: { label: "{{long}}".repeat(5) } };
  assert.throws(() => prepareTemplate(raw, { ...inputs, long: "x".repeat(512) }, "release-desk"), /field_defaults.label/u);
});

test("directory listing validates template identity and caps the inventory", async t => {
  const root = await mkdtemp(join(tmpdir(), "cms-template-inventory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const list = () => execFileSync(process.execPath, [cli, "list", root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  await writeFile(join(root, "broken.template.json"), "{}");
  assert.throws(list, /invalid identity/u);
  await Promise.all(Array.from({ length: 100 }, (_, index) => writeFile(join(root, index + ".template.json"), JSON.stringify(definition))));
  assert.throws(list, /at most 100 templates/u);
});

test("template reuse identifies changed drafts without writing them again", async t => {
  let current;
  let writes = 0;
  const server = createServer(async (request, response) => {
    if (request.method === "POST") {
      writes++;
      let data = "";
      for await (const chunk of request) data += chunk;
      const entry = JSON.parse(data);
      current = { ...entry, id: 1, meta_json: JSON.stringify(entry.meta) };
      response.statusCode = 201;
    }
    if (!current) return response.writeHead(404).end();
    response.end(JSON.stringify({ ok: true, data: current }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const workflow = createTemplateWorkflow({ cmsOrigin: "http://127.0.0.1:" + server.address().port, bearer: "fixture-bearer" });
  const payload = { definition, inputs, slug: "release-desk", apply: true };
  assert.equal((await workflow(payload)).applied, true);
  assert.equal((await workflow(payload)).edited, undefined);
  const metadata = JSON.parse(current.meta_json);
  metadata.blocks.blocks[0].text = "Reviewed heading";
  current.meta_json = JSON.stringify(metadata);
  assert.equal((await workflow(payload)).edited, true);
  current.body = "An editor's revision.";
  const replayed = await workflow(payload);
  assert.equal(replayed.reused, true);
  assert.equal(replayed.edited, true);
  assert.equal(current.body, "An editor's revision.");
  assert.equal(writes, 1);
});

test("template preparation rejects an omitted section instead of silently losing it", () => {
  const sections = [...definition.sections];
  sections.length += 1;
  assert.throws(() => prepare({ sections }), /template\.sections\[\d+\]: expected an object/u);
});
