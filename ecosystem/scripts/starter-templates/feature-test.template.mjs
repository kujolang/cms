import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { site } from "./server.mjs";

const { kujoStarter: profile } = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
const key = () => randomBytes(32).toString("hex");

test("starter runs its declared profile", async t => {
  const hook = key();
  const bearer = key();
  const server = site({ EXTENSION_HOOK_SECRET: hook, EXTENSION_RUNTIME_BEARER: bearer }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port;
  if (profile.endsWith("-theme")) {
    const shop = profile === "commerce-theme";
    const path = shop ? "/shop" : "/articles";
    const slug = shop ? "/starter-product" : "/starter-article";
    assert.match(await (await fetch(url + path)).text(), new RegExp(path + slug));
    assert.doesNotMatch(await (await fetch(url + path + "?q=no-results")).text(), new RegExp(path + slug));
    assert.match(await (await fetch(url + path + slug)).text(), shop ? /Notebook.*12\.00/u : /A published demo article/u);
    assert.equal((await fetch(url + path + "/missing")).status, 404);
  }
  if (profile === "browser-plugin" || profile === "hybrid-plugin") {
    assert.match(await (await fetch(url)).text(), /aria-controls="example-details"/u);
    assert.match(await (await fetch(url + "/browser.mjs")).text(), /export function mount/u);
    const { mount } = await import("./browser.mjs");
    const details = { hidden: true };
    let click;
    let expanded;
    const button = { setAttribute(_, value) { expanded = value; }, addEventListener(_, callback) { click = callback; } };
    mount({ querySelector: selector => selector === "[data-toggle]" ? button : details });
    assert.equal(expanded, "false");
    click();
    assert.equal(details.hidden, false);
    assert.equal(expanded, "true");
  }
  if (profile === "hybrid-plugin" || profile === "agent-plugin") {
    assert.equal((await fetch(url + "/v1/status")).status, 401);
    const authorized = await fetch(url + "/v1/status", { headers: { authorization: "Bearer " + bearer } });
    assert.deepEqual(await authorized.json(), { ready: true });
  }
  if (profile === "webhook-plugin") {
    const event = { event_id: "fixture-event-01", event_type: "entry.published", resource: "entry", action: "published" };
    const publish = (body, valid = true) => fetch(url + "/webhooks/cms", {
      method: "POST", body,
      headers: {
        "x-cms-webhook-id": event.event_id, "x-cms-webhook-event": event.event_type,
        "x-cms-webhook-signature": "sha256=" + createHash("sha256").update(body).update(".").update(valid ? hook : key()).digest("hex"),
      },
    });
    const body = JSON.stringify(event);
    assert.equal((await publish(body, false)).status, 401);
    assert.equal((await publish(body)).status, 202);
    assert.deepEqual(await (await publish(body)).json(), { accepted: true, duplicate: true });
    assert.equal((await publish(JSON.stringify({ ...event, resource_id: 2 }))).status, 409);
  }
});
