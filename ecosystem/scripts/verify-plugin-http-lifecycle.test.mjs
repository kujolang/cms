import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

const packages = new URL("../packages/", import.meta.url);
const { missions } = JSON.parse(await readFile(new URL("../mission.json", import.meta.url)));
const clients = [];
for (const mission of missions.filter(item => item.kind === "plugin")) {
  const entry = new URL("../" + mission.release.directory + "/../src/http.mjs", import.meta.url);
  try {
    await readFile(entry);
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  clients.push({ name: mission.name, fetchJson: (await import(entry)).fetchJson });
}

test("package-local JSON clients release upstream bodies and keep their response contract", async t => {
  assert.equal(clients.length, 31);
  for (const { name, fetchJson } of clients) {
    await t.test(name, async st => {
      let cancelCount = 0;
      let pulls = 0;
      const mock = st.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
        pull() { pulls++; },
        cancel() { cancelCount++; throw new Error("The server closed its stream"); },
      }, { highWaterMark: 0 }), { status: 409 }));
      assert.deepEqual(await fetchJson("https://fixture.invalid"), { status: 409, data: null });
      assert.equal(cancelCount, 1);
      assert.equal(pulls, 0);
      mock.mock.mockImplementation(async () => new Response(new ReadableStream({
        pull(controller) { pulls++; controller.close(); },
        cancel() { cancelCount++; },
      }, { highWaterMark: 0 }), { headers: { "content-length": "21", "content-encoding": "identity" } }));
      await assert.rejects(fetchJson("https://fixture.invalid", { maxBytes: 20 }), /configured response limit/u);
      assert.equal(cancelCount, 2);
      assert.equal(pulls, 0, "An oversized identity response should never be pulled");
      mock.mock.mockImplementation(async () => new Response("{\"ok\":true}", {
        headers: { "content-length": "123", "content-encoding": "gzip" },
      }));
      assert.deepEqual(await fetchJson("https://fixture.invalid", { maxBytes: 20 }), { status: 200, data: { ok: true } });
    });
  }
});

test("a compressed upstream response still has its decoded bytes bounded", async t => {
  const { fetchJson } = await import(new URL("page-builder/src/http.mjs", packages));
  const compressed = gzipSync(JSON.stringify({ text: "x".repeat(512) }));
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", "content-length": compressed.length });
    response.end(compressed);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(fetchJson("http://127.0.0.1:" + server.address().port, { maxBytes: 100 }), /configured response limit/u);
});
