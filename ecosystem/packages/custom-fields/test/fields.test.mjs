import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { compileDefinition, InvalidFields, validateFields } from "../src/fields.mjs";
import { createValidationServer } from "../src/server.mjs";
import { createFieldWorkflow } from "../src/cms.mjs";

const example = async (name) => JSON.parse(await readFile(new URL("../examples/" + name + ".json", import.meta.url), "utf8"));
const definition = await example("listing-fields");
const sample = await example("listing-values");

test("validates all field types and emits bounded typed reference paths", () => {
  const values = { ...sample, price: 0, available: false, listed_on: "2024-02-29", photos: [{ image: 2, caption: "Garden" }], agent: 7 };
  const result = validateFields(definition, values);
  assert.deepEqual(result.values, values);
  assert.deepEqual(result.references, [
    { id: 2, path: "values.photos[0].image", kind: "media" },
    { id: 7, path: "values.agent", kind: "relationship", content_type: "page" },
  ]);
});

test("rejects invalid values without type coercion", () => {
  for (const [changes, path] of [
    [{ price: "50" }, "values.price"], [{ available: 0 }, "values.available"],
    [{ listed_on: "2025-02-29" }, "values.listed_on"], [{ category: "business" }, "values.category"],
    [{ features: ["garden", "garden"] }, "values.features"], [{ photos: [{ image: 0 }] }, "values.photos[0].image"],
    [{ address: { street: "One Lane" } }, "values.address.city"], [{ agent: 2.5 }, "values.agent"],
    [{ extra: true }, "values.extra"],
  ]) {
    assert.throws(() => validateFields(definition, { ...sample, ...changes }),
      (error) => error instanceof InvalidFields && error.path === path);
  }
  const { price, ...withoutPrice } = sample;
  assert.equal(price, 314000);
  assert.throws(() => validateFields(definition, withoutPrice), /required/u);
});

test("blocks unsupported definitions, prototype keys and overlarge content", () => {
  const model = (fields) => ({ schema: "kujo.cms.custom-fields/v1", fields });
  assert.throws(() => compileDefinition(model(JSON.parse('{"__proto__":{"type":"text"}}'))), /invalid field key/u);
  assert.throws(() => compileDefinition(model({ dangerous: { type: "text", script: "unsupported" } })), /unknown field/u);
  assert.throws(() => compileDefinition(model({ day: { type: "unknown" } })), /unknown field type/u);
  assert.throws(() => compileDefinition(model({ value: { type: "select", choices: ["x", "x"] } })), /unique/u);
  assert.throws(() => compileDefinition(model({ value: { type: "number", min: 2, max: 1 } })), /ordered/u);
  const large = Object.fromEntries(Array.from({ length: 12 }, (_, index) => ["field" + index, { type: "text" }]));
  const data = Object.fromEntries(Object.keys(large).map((key) => [key, " ".repeat(8192)]));
  assert.throws(() => validateFields(model(large), data), /64 KiB/u);
});

test("validation connector enforces authorization and body limits and returns field errors", async (t) => {
  const bearer = randomBytes(32).toString("hex");
  const server = createValidationServer({ bearer });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => server.close(done)));
  const origin = "http://127.0.0.1:" + server.address().port;
  const validate = (values, authorization = "Bearer " + bearer, headers = {}) => fetch(origin + "/v1/validate", {
    method: "POST", headers: { "content-type": "application/json", authorization, ...headers },
    body: JSON.stringify({ definition, values }),
  });
  assert.equal((await fetch(origin + "/health")).status, 200);
  assert.equal((await validate(sample, "Bearer wrong")).status, 401);
  assert.equal((await validate(sample, undefined, { origin: "https://web.test" })).status, 401);
  assert.deepEqual(await (await validate(sample)).json(), { valid: true, references: 0 });
  const result = await (await validate({ ...sample, price: -1 })).json();
  assert.equal(result.valid, false);
  assert.equal(result.path, "values.price");
  assert.equal((await validate({ ...sample, huge: " ".repeat(128 * 1024) })).status, 413);
});

test("inline and nested property ordering alone do not write another CMS revision", async (t) => {
  const fieldModel = { schema: "kujo.cms.custom-fields/v1", fields: {
    name: { type: "text" },
    location: { type: "group", fields: { line: { type: "text" }, city: { type: "text" } } },
  } };
  let writes = 0;
  const server = createServer((request, response) => {
    if (request.method === "PATCH") writes++;
    const data = request.url === "/v1/content-types/2"
      ? { type_key: "page", supports_json: JSON.stringify({ custom_fields: fieldModel }) }
      : { content_type_key: "page", updated_at: "fixed", meta_json: '{"custom_fields":{"location":{"city":"Detroit","line":"First"},"name":"Example"}}' };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, data }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(done => server.close(done)));
  const workflow = createFieldWorkflow({ cmsOrigin: "http://127.0.0.1:" + server.address().port, bearer: "fixture" });
  const result = await workflow({ entryId: 1, contentTypeId: 2, apply: true,
    values: { name: "Example", location: { line: "First", city: "Detroit" } } });
  assert.equal(result.changed, false);
  assert.equal(writes, 0);
});

const checkField = (descriptor, value) => validateFields({ schema: "kujo.cms.custom-fields/v1", fields: { example: descriptor } }, { example: value }).values.example;

test("opt-in text trimming occurs before length validation", () => {
  assert.equal(checkField({ type: "text", trim: true, max: 4 }, "  Hill  "), "Hill");
  assert.equal(checkField({ type: "text" }, "  Hill  "), "  Hill  ");
  assert.throws(() => checkField({ type: "text", trim: true, min: 1 }, "  "), /length/u);
});

test("numeric integer constraints reject fractions and unsafe integers", () => {
  const rule = { type: "number", integer: true };
  assert.equal(checkField(rule, 2), 2);
  for (const value of [2.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => checkField(rule, value), /safe integer/u);
});

test("date bounds validate calendar days and enforce inclusive date ranges", () => {
  const rule = { type: "date", min: "2024-02-29", max: "2024-10-01" };
  assert.equal(checkField(rule, "2024-02-29"), "2024-02-29");
  assert.throws(() => checkField(rule, "2024-10-02"), /outside/u);
  assert.throws(() => checkField({ ...rule, min: "2024-02-30" }, "2024-10-01"), /valid calendar/u);
});

test("a configured option group requires a child but accepts affirmative or negative values", () => {
  const rule = { type: "group", at_least_one: true, fields: { flag: { type: "boolean" } } };
  assert.deepEqual(checkField(rule, { flag: false }), { flag: false });
  assert.throws(() => checkField(rule, {}), /group field/u);
});

test("repeated rows can require unique scalar keys after normalization", () => {
  const rule = { type: "repeater", unique_by: "name", fields: { name: { type: "text", trim: true } } };
  assert.deepEqual(checkField(rule, [{ name: " A " }, { name: "B" }]), [{ name: "A" }, { name: "B" }]);
  for (const row of [{ name: " A " }, {}]) assert.throws(() => checkField(rule, [{ name: "A" }, row]), /values.example\[1\].name.*unique/u);
});

test("scheduled entries require public relationship targets before native publication", async t => {
  const model = { schema: "kujo.cms.custom-fields/v1", fields: { related: { type: "relationship", content_type: "page" } } };
  let targetPublic = false;
  const requests = [];
  const server = createServer((request, response) => {
    if (request.url === "/v1/entries/3") {
      requests.push(request.headers.authorization ?? null);
      if (!targetPublic && !request.headers.authorization) return response.writeHead(404).end();
    }
    const data = request.url === "/v1/content-types/2"
      ? { type_key: "page", supports_json: JSON.stringify({ custom_fields: model }) }
      : request.url === "/v1/entries/3" ? { content_type_key: "page", status: targetPublic ? "published" : "draft" }
        : { content_type_key: "page", updated_at: "fixed", status: "scheduled", meta_json: "{}" };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, data }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(done => server.close(done)));
  const workflow = createFieldWorkflow({ cmsOrigin: "http://127.0.0.1:" + server.address().port, bearer: "fixture" });
  const input = { entryId: 1, contentTypeId: 2, values: { related: 3 } };
  await assert.rejects(workflow(input), { path: "values.related" });
  targetPublic = true;
  assert.equal((await workflow(input)).references[0].id, 3);
  assert.deepEqual(requests, [null, null]);
});

test("sparse authored choices and repeated rows fail before serialization", () => {
  assert.throws(() => compileDefinition({ schema: "kujo.cms.custom-fields/v1",
    fields: { category: { type: "select", choices: Array(1) } } }), /choices/u);
  assert.throws(() => validateFields(definition, { ...sample, photos: Array(1) }), /photos\[0\]/u);
});
