import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createDonationsServer } from "../src/server.mjs";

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

const folder = await mkdtemp(join(tmpdir(), "donations-browser-"));
const reservation = createServer();
await new Promise((done) => reservation.listen(0, "127.0.0.1", done));
const port = reservation.address().port;
await new Promise((done) => reservation.close(done));
const origin = `http://127.0.0.1:${port}`;
const bearer = () => randomBytes(32).toString("hex");
const settlementBearer = bearer();
const campaignSource = JSON.parse(await readFile(new URL("../fixtures/campaigns.json", import.meta.url), "utf8"));
const app = createDonationsServer({
  siteUrl: origin, campaignSource, databasePath: join(folder, "donations.sqlite"),
  paymentsOrigin: "http://127.0.0.1:4336", checkoutBearer: bearer(), settlementBearer, adminBearer: bearer(),
  fetchImpl: async (url, options) => {
    if (url.endsWith("/health")) return Response.json({ ready: true, provider: "stripe", mode: "test" });
    const { order_id } = JSON.parse(options.body);
    return Response.json({ order_id, currency: "USD", amount_minor: 1500,
      provider_session_id: "cs_test_browser123", checkout_url: "https://checkout.stripe.com/c/pay/cs_test_browser123" });
  },
});
await new Promise((done) => app.server.listen(port, "127.0.0.1", done));
const chromeData = join(folder, "chrome");
const chrome = spawn(chromePath, [
  "--headless=new", "--disable-background-networking", "--disable-component-update", "--no-first-run",
  "--no-default-browser-check", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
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
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent("about:blank"), { method: "PUT" });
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
  let hosted = false;
  let interceptionFailure;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method !== "Fetch.requestPaused") return;
    const { requestId, request } = message.params;
    void (async () => {
      assert.equal(request.url, "https://checkout.stripe.com/c/pay/cs_test_browser123");
      hosted = true;
      await send("Fetch.fulfillRequest", {
        requestId, responseCode: 302, responseHeaders: [{ name: "Location", value: origin + "/checkout/return" }],
      });
    })().catch((error) => { interceptionFailure = error; });
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://checkout.stripe.com/*" }] });
  await send("Page.navigate", { url: origin + "/campaigns/community-garden" });
  await waitText("Community garden supplies");
  await eventually(() => evaluate('Boolean(document.querySelector("[data-amount]"))'));
  await click("USD 15.00");
  await evaluate('document.querySelector("input[name=donor_name]").value = "Fictional browser donor";');
  await click("Go to test checkout");
  await waitText("Waiting for a verified test payment.");
  assert.ifError(interceptionFailure);
  assert.equal(hosted, true);
  const address = await evaluate("location.href");
  assert.equal(address, origin + "/checkout/return");
  const order_id = await evaluate('document.querySelector("select").value');
  const response = await fetch(origin + "/v1/integrations/payments", {
    method: "POST", headers: { authorization: "Bearer " + settlementBearer, "content-type": "application/json" },
    body: JSON.stringify({ order_id, event_id: randomUUID(), amount_minor: 1500, currency: "USD", status: "paid" }),
  });
  assert.equal(response.status, 200);
  await click("Check status");
  await waitText("Test-mode contribution acknowledgement");
  await waitText("Fictional browser donor");
  await waitText("Print acknowledgement");
  await send("Page.navigate", { url: origin + "/campaigns" });
  await waitText("in confirmed test contributions");
  assert.equal(await evaluate('document.querySelector("progress").value'), 1500);
  assert.equal(await evaluate('document.body.innerText.includes("Fictional browser donor")'), false);
  console.log("Chromium verified campaign selection, intercepted hosted checkout, pending and final private receipts, and public aggregate progress.");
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
