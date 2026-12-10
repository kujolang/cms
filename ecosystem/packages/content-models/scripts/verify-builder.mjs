import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createContentModelsServer } from "../src/server.mjs";

const root = resolve(process.env.CMS_REPO ?? join(import.meta.dirname, "../../../.."));
const { fixtureCms, install } = await import(pathToFileURL(join(root, "ecosystem/blueprints/fixture.mjs")));

async function eventually(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      if (attempt === 99) throw error;
    }
    await delay(100);
  }
  throw new Error("Browser did not reach the expected state");
}

async function connectBrowser(t, editor) {
  const profile = await mkdtemp(join(tmpdir(), "cms-content-models-profile-"));
  const chrome = spawn(process.env.CHROME_BIN, ["--headless=new", "--no-first-run", "--disable-background-networking",
    "--disable-sync", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });
  const closed = once(chrome, "exit");
  t.after(async () => {
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill("SIGTERM");
    await closed;
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  const port = await eventually(async () => Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]));
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const socket = new WebSocket(tabs.find(item => item.type === "page").webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", fail, { once: true });
  });
  t.after(() => socket.close());
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const value = JSON.parse(data);
    const complete = pending.get(value.id);
    if (complete) { pending.delete(value.id); complete(value); }
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const sequence = ++id;
      pending.set(sequence, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
      socket.send(JSON.stringify({ id: sequence, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? "Browser evaluation failed");
    return response.result.value;
  }
  const waitText = async value => {
    try { return await eventually(() => evaluate(`document.body.innerText.includes(${JSON.stringify(value)})`)); }
    catch { throw new Error("Browser did not display " + value + ": " + await evaluate("document.body.innerText")); }
  };
  await send("Page.navigate", { url: editor + "/" });
  await waitText("Content Models");
  await eventually(() => evaluate("document.getElementById('load')?.disabled === false"));
  return { evaluate, waitText, send };
}

test("Content Models edits native definitions and previews published and draft entries before applying", { timeout: 90_000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const editor = "http://127.0.0.1:" + port;
  const server = createContentModelsServer({ cmsOrigin: base, editorOrigin: editor }).listen(port, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const installed = await install(env, "content_models", "content-models", "plugin");
  const activate = await fetch(base + "/v1/plugins/" + installed.extension.id, {
    method: "PATCH", headers: { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "active" }),
  });
  assert.equal(activate.status, 200);
  const manager = await request("/v1/users", { payload: {
    username: "fixture-model-operator", display_name: "Fixture Model Operator", email: "fixture-model-operator@example.test",
    role_key: "super_admin", status: "active", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(20).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: manager.id } })).session.token;
  const taxonomy = await request("/v1/taxonomies", { payload: { taxonomy_key: "region", label: "Regions" } });
  await request("/v1/taxonomies", { payload: { taxonomy_key: "topic", label: "Topics" } });
  const term = await request("/v1/taxonomies/" + taxonomy.id + "/terms", { payload: { slug: "coast", name: "Coast" } });
  async function call(path, body, expected = 200, authorized = true) {
    const response = await fetch(editor + path, {
      method: body ? "POST" : "GET", headers: { ...(authorized && { authorization: "Bearer " + token }),
        ...(body && { "Content-Type": "application/json", origin: editor }) }, ...(body && { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  await call("/v1/models", null, 401, false);
  const workspace = await call("/v1/models");
  assert.ok(workspace.taxonomies.some(item => item.key === "region" && item.label === "Regions"));
  const portable = { schema: "kujo.cms.content-model/v1", type_key: "review", label: "Reviews", singular_label: "Review",
    description: "Fictional field reviews.", taxonomies: ["region", "topic"],
    fields: { score: { type: "number", label: "Score", min: 0, max: 10, required: true } } };
  const sample = await call("/v1/models/sample", { model: portable, values: { score: 4 } });
  assert.deepEqual(sample, { valid: true, values: { score: 4 }, references: [] });
  assert.equal((await call("/v1/models/sample", { model: portable, values: { score: 15 } })).path, "values.score");
  let browser;
  if (process.env.CHROME_BIN) {
    browser = await connectBrowser(t, editor);
    const { evaluate, waitText } = browser;
    await evaluate(`document.getElementById("session").value = ${JSON.stringify(token)}; document.getElementById("load").click()`);
    await waitText("Regions (region)");
    await evaluate(`for (const [key, value] of Object.entries(${JSON.stringify(portable)})) {
      const input = document.getElementById("model").elements.namedItem(key);
      if (input) input.value = value;
    }
    for (const key of ["region", "topic"]) document.querySelector('#taxonomies input[value="' + key + '"]').click();
    document.getElementById("add").click();
    const row = document.querySelector("#fields > fieldset");
    row.querySelectorAll('input[type=text]')[0].value = "score";
    row.querySelectorAll('input[type=text]')[1].value = "Score";
    row.querySelector("select").value = "number";
    row.querySelector("select").dispatchEvent(new Event("change", { bubbles: true }));
    row.querySelector('input[type=checkbox]').click();
    row.querySelectorAll('input[type=number]')[0].value = "0";
    row.querySelectorAll('input[type=number]')[1].value = "10";
    document.getElementById("model").requestSubmit();
    `);
    await waitText("Previewed create · 0 conflicts.");
    await evaluate('document.getElementById("apply").click()');
    await waitText("Model saved.");
    const exported = await evaluate(`(async () => {
      let blob, filename;
      const create = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = value => { blob = value; return create.call(URL,value); };
      HTMLAnchorElement.prototype.click = function () { filename = this.download; };
      try {
        document.getElementById("export").click();
        return { filename, contents: await blob.text() };
      } finally {
        URL.createObjectURL = create;
        HTMLAnchorElement.prototype.click = click;
      }
    })()`);
    assert.equal(exported.filename,"review.json");
    assert.deepEqual(JSON.parse(exported.contents), portable);
    await writeFile(join(scratch,exported.filename),exported.contents,{mode:0o600});
    await evaluate('document.getElementById("models").value = ""; document.getElementById("models").dispatchEvent(new Event("change"))');
    const { root: doc } = await browser.send("DOM.getDocument");
    const file = await browser.send("DOM.querySelector", { nodeId: doc.nodeId, selector: "#source" });
    await browser.send("DOM.setFileInputFiles", { files: [join(scratch, "review.json")], nodeId: file.nodeId });
    await waitText("Portable model imported.");
    assert.equal(await evaluate('document.querySelector("input[name=type_key]").value'), "review");
    assert.equal(await evaluate('document.querySelector("#taxonomies input[value=region]").checked'), true);
  } else {
    const planned = await call("/v1/models/preview", portable);
    assert.deepEqual(planned.taxonomyChanges.added, ["region", "topic"]);
    assert.equal((await call("/v1/models/apply", { model: portable, token: planned.token })).applied, true);
  }
  assert.deepEqual((await call("/v1/models")).models.find(item => item.type_key === "review"), portable);

  const rows = [];
  for (const [status, score] of [["published", 3], ["draft", 9]]) {
    rows.push(await request("/v1/entries", { payload: {
      content_type_key: "review", slug: "review-" + status, title: "Fixture " + status, status,
      body: "Fictional content.", meta: { custom_fields: { score } }, term_ids: [term.id],
    } }));
  }
  const bad = { ...portable, fields: { score: { ...portable.fields.score, max: 8 } } };
  const conflict = await call("/v1/models/preview", bad);
  assert.deepEqual(conflict.checkedStatuses, { published: 1, draft: 1, other: 0 });
  assert.deepEqual(conflict.conflicts.map(item => item.entry_id), [rows[1].id]);
  await call("/v1/models/apply", { model: bad, token: conflict.token }, 409);
  const renamed = await call("/v1/models/migration-preview", { type_key: "review", from: "score", to: "rating" });
  assert.deepEqual(renamed, { from: "score", to: "rating", checked: 2, affected: 2 });
  await call("/v1/models/migration-preview", { type_key: "review", from: "score", to: "rating", expected_plan: "a".repeat(64) }, 400);

  if (browser) {
    const { evaluate, waitText } = browser;
    await evaluate(`const max = document.querySelectorAll('#fields input[type=number]')[1]; max.value = "8";
      document.getElementById("model").requestSubmit();`);
    await waitText("1 published · 1 draft");
    await waitText("1 conflicts");
    assert.equal(await evaluate('document.getElementById("apply").disabled'), true);
    await evaluate(`document.getElementById("rename-to").value = "rating"; document.getElementById("migration").requestSubmit()`);
    await waitText("would update 2 of 2 entries. No changes applied.");
    await evaluate(`document.querySelectorAll('#fields input[type=number]')[1].value = "10";
      document.querySelector('#taxonomies input[value=region]').click(); document.getElementById("model").requestSubmit();`);
    await waitText("2 linked entries retain their terms");
    await evaluate('document.getElementById("apply").click()');
    await waitText("Model saved.");
  } else {
    const shorter = { ...portable, taxonomies: ["topic"] };
    const change = await call("/v1/models/preview", shorter);
    assert.deepEqual(change.taxonomyChanges.removed, [{ key: "region", linked_entries: 2 }]);
    await call("/v1/models/apply", { model: shorter, token: change.token });
  }
  const saved = (await call("/v1/models")).models.find(item => item.type_key === "review");
  assert.deepEqual(saved.taxonomies, ["topic"]);
  assert.deepEqual(saved.fields, portable.fields);
  for (const row of rows) {
    const entry = await request("/v1/entries/" + row.id + "?include=terms");
    assert.deepEqual(JSON.parse(entry.meta_json).custom_fields, JSON.parse(row.meta_json).custom_fields);
    assert.ok(entry.terms.some(item => item.id === term.id));
  }
});
