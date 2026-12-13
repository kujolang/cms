import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createFormsServer } from "../src/server.mjs";

const chromePath = process.env.CHROME_BIN;
if (!chromePath) throw new Error("Set CHROME_BIN to your Chromium or Google Chrome executable.");

async function eventually(check) {
  for (let count = 0; count < 80; count += 1) {
    try {
      const value = await check();
      if (value) return value;
    } catch { /* allow the isolated browser to finish loading */ }
    await sleep(125);
  }
  throw new Error("The browser did not reach the expected state.");
}

const folder = await mkdtemp(join(tmpdir(), "forms-builder-browser-"));
const reservation = createServer();
await new Promise((done) => reservation.listen(0, "127.0.0.1", done));
const port = reservation.address().port;
await new Promise((done) => reservation.close(done));
const origin = `http://127.0.0.1:${port}`;
const bearer = "forms-builder-local-browser-fixture-bearer";
const app = createFormsServer({ origin, adminBearer: bearer, databasePath: join(folder, "forms.sqlite") });
await new Promise((done) => app.server.listen(port, "127.0.0.1", done));
const chromeData = join(folder, "chrome");
const chrome = spawn(chromePath, [
  "--headless=new", "--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--no-default-browser-check", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
  "--user-data-dir=" + chromeData, "about:blank",
], { stdio: "ignore" });
const chromeExited = new Promise((done) => {
  chrome.once("exit", done);
  chrome.once("error", done);
});
let socket;
try {
  const debugPort = await eventually(async () => Number((await readFile(join(chromeData, "DevToolsActivePort"), "utf8")).split("\n")[0]));
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent(origin + "/admin"), { method: "PUT" });
  const session = await target.json();
  socket = new WebSocket(session.webSocketDebuggerUrl);
  await once(socket, "open");
  const operations = new Map();
  let sequence = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (!operations.has(message.id)) return;
    const { resolve, reject } = operations.get(message.id);
    operations.delete(message.id);
    if (message.error || message.result?.exceptionDetails) reject(new Error("Chromium command failed."));
    else resolve(message.result);
  });
  async function send(method, params) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      operations.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  const click = (name) => evaluate(`Array.from(document.querySelectorAll("button")).find((button) => button.textContent === ${JSON.stringify(name)}).click()`);
  const waitText = (value) => eventually(() => evaluate(`document.body.innerText.includes(${JSON.stringify(value)})`));
  async function unlock() {
    await waitText("Administration bearer");
    await evaluate(`document.querySelector("input[type=password]").value = ${JSON.stringify(bearer)}`);
    await click("Open workspace");
    await waitText("Design a form");
  }

  await waitText("Administration bearer");
  await evaluate(`
    globalThis.originalFetch = globalThis.fetch;
    globalThis.fetch = async (path, options) => {
      const response = await globalThis.originalFetch(path, options);
      if (path === "/v1/admin/forms") {
        await new Promise(resolve => { globalThis.releaseWorkspace = resolve; });
      }
      return response;
    };
    document.querySelector("input[type=password]").value = ${JSON.stringify(bearer)};
  `);
  await click("Open workspace");
  await eventually(() => evaluate('typeof globalThis.releaseWorkspace === "function"'));
  await click("Lock");
  await evaluate('globalThis.releaseWorkspace(); globalThis.fetch = globalThis.originalFetch; true;');
  await eventually(() => evaluate('![...document.querySelectorAll("button")].find(button => button.textContent === "Open workspace").disabled'));
  assert.equal(await evaluate('document.querySelector("#notice").textContent'), "Workspace locked.");
  assert.equal(await evaluate('document.body.innerText.includes("Design a form")'), false);
  assert.equal(await evaluate('document.querySelector("input[type=password]").value'), "");

  await unlock();
  await evaluate(`const template = [...document.querySelectorAll("select")].find((list) => [...list.options].some((option) => option.value === "service-inquiry")); template.value = "service-inquiry";`);
  await click("Start with template");
  await waitText("Postal code");
  await click("Preview current form");
  await waitText("Request a service preview");
  assert.equal(await evaluate("document.querySelector('[name=postcode]').disabled"), true);
  await evaluate(`const previewTopic = document.querySelector("[name=topic]"); previewTopic.value = "Quote"; previewTopic.dispatchEvent(new Event("change", { bubbles: true }));`);
  assert.equal(await evaluate("document.querySelector('[name=postcode]').disabled"), false);
  assert.equal((await fetch(origin + "/forms/service-inquiry")).status, 404);
  await click("Close preview");
  await evaluate(`
    document.querySelector("details").open = true;
    const byLabel = label => [...document.querySelectorAll("details label")].find(item => item.firstChild.textContent === label);
    byLabel("Color palette").querySelector("select").value = "ink";
    byLabel("Field layout").querySelector("select").value = "two_columns";
    byLabel("Submit button label").querySelector("input").value = "Request quote";
    byLabel("Success message").querySelector("input").value = "Thank you for your request.";
    document.querySelector(".editor-field").querySelectorAll(".field-actions button")[2].click();
  `);
  await evaluate(`document.querySelector('label:has(> input[type=checkbox]) input').click()`);
  await click("Save form");
  await waitText("Open published form");
  await evaluate(`[...document.querySelectorAll("label")].find((label) => label.textContent === "New draft key").querySelector("input").value = "inquiry-copy"`);
  await click("Duplicate as draft");
  await waitText("Draft duplicated.");
  assert.equal((await fetch(origin + "/forms/inquiry-copy")).status, 404);
  const { items } = await (await fetch(origin + "/v1/admin/forms", { headers: { authorization: "Bearer " + bearer } })).json();
  const draft = items.find((item) => item.key === "inquiry-copy");
  assert.equal(draft.revision, 1);
  assert.equal(draft.published, false);
  const original = items.find((item) => item.key === "service-inquiry");
  assert.deepEqual(draft.fields, original.fields);
  assert.equal(original.fields[0].key, "topic");
  assert.deepEqual(draft.presentation, original.presentation);
  assert.equal(original.presentation.submit_label, "Request quote");
  await send("Page.navigate", { url: origin + "/forms/service-inquiry" });
  await waitText("Request a service");
  assert.equal(await evaluate("document.querySelector('form.palette-ink.layout-two-columns button[type=submit]').textContent"), "Request quote");
  assert.equal(await evaluate("document.querySelector('[name=postcode]').disabled"), true);
  await evaluate(`const topic = document.querySelector("[name=topic]"); topic.value = "Quote"; topic.dispatchEvent(new Event("change", { bubbles: true }));`);
  assert.equal(await evaluate("document.querySelector('[name=postcode]').disabled"), false);
  await evaluate(`document.querySelector("[name=email]").value = "reader@example.test"; document.querySelector("[name=postcode]").value = "12345"; document.querySelector("[name=message]").value = "Please send a quote."; document.querySelector("button[type=submit]").click();`);
  await waitText("Thank you for your request.");
  const saved = items.find((item) => item.key === "service-inquiry");
  const edit = await fetch(origin + "/v1/admin/forms", { method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify({ key: saved.key, revision: saved.revision, definition: {
      label: saved.label, published: saved.published, presentation: saved.presentation,
      fields: saved.fields.map(field => field.key === "postcode" ? { ...field, label: "Updated postcode label" } : field),
    } }),
  });
  assert.equal((await edit.json()).revision, 2);
  await send("Page.navigate", { url: origin + "/admin" });
  await unlock();
  await click("Load inbox");
  await waitText("Please send a quote.");
  await click("Load labels from revision 1");
  await waitText("Showing field labels from the submitted revision.");
  assert.ok(await evaluate(`[...document.querySelectorAll("dt")].some(term => term.textContent === "Postal code")`));
  await evaluate(`const status = document.querySelector("fieldset select"); status.value = "reviewed";`);
  await click("Save status");
  await waitText("Moderation status saved.");
  await evaluate(`
    globalThis.normalInboxFetch = globalThis.fetch;
    globalThis.fetch = (path, options) => path.startsWith("/v1/admin/inbox?")
      ? Promise.resolve(Response.json({ items: Array.from({ length: 25 }, () => ({ id: "sample", key: "fixture-form", created_at: "2026-01-01", values: { result: "25 final submissions" }, status: "new" })),
          next_offset: null, truncated: true }))
      : globalThis.normalInboxFetch(path, options);
  `);
  await click("Load inbox");
  await waitText("25 final submissions");
  assert.equal(await evaluate('[...document.querySelectorAll("button")].some(button => button.textContent === "Next page")'), false);
  await waitText("Refine the filters to see more submissions.");
  await evaluate('globalThis.fetch = globalThis.normalInboxFetch;');

  console.log("Chromium verified draft preview, template editing, conditional submission and revision-backed inbox moderation.");
} finally {
  socket?.close();
  chrome.kill();
  await chromeExited;
  await app.close();
  await rm(folder, { recursive: true, force: true });
}
