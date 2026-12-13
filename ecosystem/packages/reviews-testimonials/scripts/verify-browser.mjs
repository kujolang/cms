import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createReviewsServer } from "../src/server.mjs";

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

const folder = await mkdtemp(join(tmpdir(), "reviews-browser-"));
const reservation = createServer();
await new Promise((done) => reservation.listen(0, "127.0.0.1", done));
const port = reservation.address().port;
await new Promise((done) => reservation.close(done));
const origin = `http://127.0.0.1:${port}`;
const bearer = "reviews-local-browser-fixture-bearer";
const app = createReviewsServer({ publicOrigin: origin, adminBearer: bearer, databasePath: join(folder, "reviews.sqlite") });
await new Promise((done) => app.server.listen(port, "127.0.0.1", done));
const chromeData = join(folder, "chrome");
const chrome = spawn(chromePath, [
  "--headless=new", "--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--no-default-browser-check", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--user-data-dir=" + chromeData, "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let startupLog = "";
chrome.stderr.on("data", (chunk) => { startupLog = (startupLog + chunk).slice(-3000); });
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
    await eventually(() => evaluate('document.readyState === "complete" && location.pathname === "/admin"'));
    await waitText("Administration bearer");
    await evaluate(`document.querySelector("input[type=password]").value = ${JSON.stringify(bearer)}`);
    await click("Open workspace");
    await waitText("Collections");
  }

  await waitText("Administration bearer");
  await evaluate(`
    globalThis.originalFetch = globalThis.fetch;
    globalThis.fetch = async (path, options) => {
      const response = await globalThis.originalFetch(path, options);
      if (path === "/v1/admin/collections") {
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
  assert.equal(await evaluate('document.body.innerText.includes("Collections")'), false);
  assert.equal(await evaluate('document.querySelector("input[type=password]").value'), "");

  await unlock();
  await evaluate(`const collection = document.querySelector("#workspace section"); const inputs = collection.querySelectorAll("input"); inputs[0].value = "roofing"; inputs[1].value = "Roofing";`);
  await click("Create collection");
  await waitText("Collection created.");
  await evaluate(`
    document.querySelector("#workspace details").open = true;
    document.querySelector("#workspace details select").value = "ink";
  `);
  await click("Save collection styles");
  await waitText("Collection styles saved.");
  await send("Page.navigate", { url: origin + "/reviews/roofing" });
  await waitText("Share your experience");
  await eventually(() => evaluate('document.body.classList.contains("review-palette-ink") && !document.querySelector("button[type=submit]").disabled'));
  await evaluate(`document.querySelector("[name=author]").value = "Fictional fixture author"; document.querySelector("[name=title]").value = "Helpful fixture service"; document.querySelector("[name=body]").value = "The fixture illustrates a locally tested moderation workflow."; document.querySelector("[name=rating]").value = "5"; document.querySelector("[name=publishConsent]").click(); document.querySelector("[name=testimonialConsent]").click(); document.querySelector("button[type=submit]").click();`);
  await waitText("Review received for moderation.");
  assert.equal(await evaluate(`document.body.innerText.includes("Helpful fixture service")`), false);
  await send("Page.navigate", { url: origin + "/admin" });
  await unlock();
  await click("Load reviews");
  await waitText("Helpful fixture service");
  const operatorHeaders = { authorization: "Bearer " + bearer, "content-type": "application/json" };
  const { items: [pending] } = await (await fetch(origin + "/v1/admin/inbox", { headers: operatorHeaders })).json();
  const moderate = (status, expected_revision) => fetch(origin + "/v1/admin/inbox/" + pending.id, {
    method: "POST", headers: operatorHeaders, body: JSON.stringify({ status, testimonial: false, expected_revision }),
  });
  assert.equal((await moderate("rejected", pending.revision)).status, 200);
  await click("Save moderation");
  await waitText("The review changed. Reload the moderation inbox.");
  const { items: [changed] } = await (await fetch(origin + "/v1/admin/inbox", { headers: operatorHeaders })).json();
  assert.equal(changed.status, "rejected");
  assert.equal((await moderate("pending", changed.revision)).status, 200);
  await evaluate('globalThis.reviewBeforeReload = document.querySelector("#workspace article");');
  await click("Load reviews");
  await eventually(() => evaluate('(() => { const article = document.querySelector("#workspace article"); return article && article !== globalThis.reviewBeforeReload && article.querySelector("select").value === "pending"; })()'));
  await evaluate(`const review = document.querySelector("#workspace article"); review.querySelector("select").value = "approved"; review.querySelector("input[type=checkbox]").click();`);
  await click("Save moderation");
  await waitText("Moderation saved.");
  const { items: featured } = await (await fetch(origin + "/v1/testimonials/roofing")).json();
  assert.equal(featured[0]?.title, "Helpful fixture service");
  await evaluate(`
    globalThis.normalInboxFetch = globalThis.fetch;
    globalThis.fetch = (path, options) => path.startsWith("/v1/admin/inbox?")
      ? Promise.resolve(Response.json({ items: Array.from({ length: 25 }, () => ({ id: "sample", title: "A final review page", body: "Fixture", author: "Fixture", rating: 5, status: "pending" })),
          next_offset: null, truncated: true }))
      : globalThis.normalInboxFetch(path, options);
  `);
  await click("Load reviews");
  await waitText("A final review page");
  assert.equal(await evaluate('[...document.querySelectorAll("button")].some(button => button.textContent === "Next page")'), false);
  await waitText("Refine the filters to see more reviews.");
  await evaluate('globalThis.fetch = globalThis.normalInboxFetch;');

  await send("Page.navigate", { url: origin + "/testimonials/roofing" });
  await waitText("Helpful fixture service");
  assert.equal(await evaluate(`document.body.innerText.includes("Verified customer")`), false);
  console.log("Chromium verified consented review submission, stale moderation rejection and public testimonial rendering.");
} catch (error) {
  const message = startupLog.trim();
  if (message) console.error(message);
  throw error;
} finally {
  socket?.close();
  chrome.kill();
  await chromeExited;
  await app.close();
  await rm(folder, { recursive: true, force: true });
}
