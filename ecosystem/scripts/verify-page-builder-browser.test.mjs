import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fixtureCms, install, patch } from "../blueprints/fixture.mjs";
import { createPageBuilder } from "../packages/page-builder/src/server.mjs";

const chromium = process.env.CMS_PAGE_BUILDER_CHROMIUM;
const secret = () => randomBytes(32).toString("hex");

async function connectBrowser(t, scratch) {
  const profile = await mkdtemp(join(scratch, "chromium-"));
  const chrome = spawn(chromium, [
    "--headless", "--no-sandbox", "--no-first-run", "--disable-background-networking",
    "--disable-default-apps", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(async () => {
    try {
      if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
        const ended = once(chrome, "exit");
        chrome.kill();
        await ended;
      }
    } finally {
      // Chromium helpers may still own the write end after the browser exits.
      chrome.stderr.destroy();
      await rm(profile, { recursive: true, force: true });
    }
  });
  let stderr = "";
  let launchError;
  chrome.stderr.on("data", data => { stderr = (stderr + data).slice(-3000); });
  chrome.once("error", error => { launchError = error; });
  const startupDeadline = Date.now() + 20_000;
  let port;
  while (Date.now() < startupDeadline) {
    if (launchError) throw launchError;
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error("Chromium exited during startup\n" + stderr);
    const metadata = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    const candidate = /^([1-9][0-9]{1,4})\n\/devtools\/browser\//u.exec(metadata)?.[1];
    if (candidate) { port = candidate; break; }
    await delay(100);
  }
  assert.ok(port, "Browser startup timeout\n" + stderr);
  const response = await fetch("http://127.0.0.1:" + port + "/json/new?about:blank", {
    method: "PUT", signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  const tab = await response.json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket, "open", { signal: AbortSignal.timeout(5000) });
  t.after(() => socket.close());

  let nextId = 0;
  const callbacks = new Map();
  const logs = [];
  const received = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id && callbacks.has(message.id)) {
      const { resolve, reject } = callbacks.get(message.id);
      callbacks.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
    if (message.method === "Log.entryAdded") logs.push(message.params.entry.text);
    if (message.method === "Network.responseReceived") {
      const { url, status } = message.params.response;
      received.set(url, status);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const deadline = setTimeout(() => {
      callbacks.delete(id);
      reject(new Error("Chromium did not respond to " + method));
    }, 5000);
    callbacks.set(id, {
      resolve: value => { clearTimeout(deadline); resolve(value); },
      reject: error => { clearTimeout(deadline); reject(error); },
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true });
    return result.result.value;
  };
  await send("Log.enable");
  await send("Network.enable");
  await send("Page.enable");
  return { send, evaluate, logs, received };
}

async function waitFor(check, description) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  assert.fail(description);
}

test("Chromium previews a real CMS blocks-only draft and saves a revision", {
  timeout: 60_000, skip: !chromium,
}, async t => {
  const { base, env, request, scratch } = await fixtureCms(t, {
    CMS_MEDIA_PUBLIC_BASE_URL: "/media", CMS_MEDIA_STORAGE_ADAPTER: "filesystem",
  });
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  const editorOrigin = "http://127.0.0.1:" + port;
  const service = createPageBuilder({ cmsOrigin: base, editorOrigin });
  const images = new Map();
  service.prependListener("request", (request, response) => {
    if (request.headers["sec-fetch-dest"] === "image") {
      response.once("finish", () => images.set(request.url, response.statusCode));
    }
  });
  service.listen(port, "127.0.0.1");
  await once(service, "listening");
  t.after(() => new Promise(resolve => {
    service.closeAllConnections();
    service.close(resolve);
  }));
  await install(env, "page_builder", "page-builder", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(row => row.plugin_key === "page_builder");
  await patch(base, env, "/v1/plugins/" + plugin.id, {
    status: "active",
    config: { ...JSON.parse(plugin.config_json), settings: { service_url: editorOrigin } },
  });
  const user = await request("/v1/users", { payload: {
    username: "review-browser-editor", email: "review-browser@example.test", display_name: "Fixture Editor",
    role_key: "super_admin", status: "active", password_hash: secret(), password_salt: secret(),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  const imageBytes = await readFile(new URL("../blueprints/real-estate-agency/media/cover.webp", import.meta.url));
  const media = await request("/v1/media/upload", { payload: {
    filename: "fixture.webp", data_base64: imageBytes.toString("base64"),
  } });
  const previewResponse = await fetch(editorOrigin + media.storage_path);
  assert.equal(previewResponse.status, 200, previewResponse.ok ? undefined : await previewResponse.text());
  assert.deepEqual(Buffer.from(await previewResponse.arrayBuffer()), imageBytes);
  const managedImage = { type: "image", src: media.storage_path, alt: "CMS-managed fixture image" };
  const externalImage = { type: "image", src: "https://127.0.0.1:1/fixture.png", alt: "External image fixture" };
  const blocks = { schema: "kujo.cms.blocks/v1", blocks: [managedImage, externalImage] };
  const draft = await request("/v1/entries", { payload: {
    content_type_key: "page", slug: "browser-check", title: "Browser check", status: "draft",
    meta: { fixture: true, blocks },
  } });
  assert.equal(draft.body, "");

  const { send, evaluate, logs, received } = await connectBrowser(t, scratch);
  const navigation = await send("Page.navigate", { url: editorOrigin + "/" });
  assert.equal(navigation.errorText, undefined);
  await waitFor(() => evaluate("document.readyState === 'complete' && !!document.getElementById('open')"),
    "Page Builder editor did not load")
    .catch(error => {
      throw new Error(error.message + "\nPage requests: " + JSON.stringify([...received]) +
        "\nBrowser logs: " + JSON.stringify(logs), { cause: error });
    });
  await evaluate(`
    const realFetch = window.fetch.bind(window);
    window.openRequests = 0;
    window.fetch = (...args) => {
      window.openRequests++;
      return new Promise(resolve => { window.releaseOpen = () => resolve(realFetch(...args)); });
    };
    document.getElementById('session').value = ${JSON.stringify(token)};
    document.getElementById('draft').value = ${draft.id};
    document.getElementById('open').requestSubmit();
    document.getElementById('open').requestSubmit();
    window.fetch = realFetch;
  `);
  assert.equal(await evaluate("window.openRequests"), 1);
  assert.equal(await evaluate("document.getElementById('workspace').inert"), true);
  await evaluate("window.releaseOpen()");
  await waitFor(() => evaluate("document.getElementById('status')?.textContent === 'Editing a private draft.'"),
    "Opening a draft in Chromium did not succeed");
  await waitFor(() => images.get(media.storage_path) === 200 || received.get(editorOrigin + media.storage_path) === 200,
    "Chromium did not load the CMS-managed image from the editor origin")
    .catch(error => {
      throw new Error(error.message + "\nImage requests: " + JSON.stringify([...images]) +
        "\nBrowser logs: " + JSON.stringify(logs), { cause: error });
    });
  const preview = await evaluate("document.getElementById('preview').srcdoc");
  assert.match(preview, /Image preview unavailable/u);
  assert.ok(!preview.includes(externalImage.src));
  assert.equal(received.has(externalImage.src), false);
  await evaluate(`
    document.getElementById('add').click();
    document.getElementById('layout').value = 'narrow';
    document.getElementById('layout').dispatchEvent(new Event('change'));
  `);
  assert.match(await evaluate("document.getElementById('preview').srcdoc"), /layout-narrow[\s\S]*New section/u);
  await evaluate("document.getElementById('save').click()");
  await waitFor(() => evaluate("document.getElementById('status')?.textContent.startsWith('Saved revision ')"),
    "Saving a draft in Chromium did not create a revision");
  const saved = await request("/v1/entries/" + draft.id);
  assert.equal(saved.body, "");
  assert.equal(saved.status, "draft");
  assert.deepEqual(JSON.parse(saved.meta_json), {
    fixture: true,
    blocks: { ...blocks, blocks: [...blocks.blocks, { type: "heading", level: 2, text: "New section" }] },
    page_builder: { layout: "narrow" },
  });
  const priorStatus = await evaluate("document.getElementById('status').textContent");
  const firstSection = "JSON.parse(document.querySelector('#sections textarea').value).type";
  await evaluate(`
    const rows = document.getElementById('sections').children;
    const transfer = new DataTransfer();
    rows[2].dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer, bubbles: true }));
    rows[0].dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true }));
  `);
  assert.equal(await evaluate(firstSection), "heading");
  await evaluate("document.getElementById('undo').click()");
  assert.equal(await evaluate(firstSection), "image");
  await evaluate(`
    document.getElementById('viewport').value = '1240';
    document.getElementById('viewport').dispatchEvent(new Event('change'));
    document.getElementById('autosave').click();
    document.getElementById('starter').value = 'feature';
    document.getElementById('add').click();
  `);
  assert.equal(await evaluate("document.getElementById('preview').width"), "1240");
  await waitFor(() => evaluate(`document.getElementById('status')?.textContent.startsWith('Saved revision ') &&
    document.getElementById('status').textContent !== ${JSON.stringify(priorStatus)}`), "Autosave did not create a revision");
  const autosaved = await request("/v1/entries/" + draft.id);
  assert.equal(JSON.parse(autosaved.meta_json).blocks.blocks.at(-1).type, "feature");
});
