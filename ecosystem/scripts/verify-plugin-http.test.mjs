import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import test from "node:test";
import { fetchJson } from "../packages/search/src/http.mjs";

test("packaged HTTP helpers match the shared transport contract", async () => {
  const root = new URL("../", import.meta.url);
  const { missions } = JSON.parse(await readFile(new URL("mission.json", root), "utf8"));
  const reference = await readFile(new URL("packages/search/src/http.mjs", root));
  let count = 0;
  for (const plugin of missions.filter(item => item.kind === "plugin")) {
    const path = plugin.release.directory.replace(/\/dist$/u, "/src/http.mjs");
    const bytes = await readFile(new URL(path, root)).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!bytes) continue;
    assert.ok(bytes.equals(reference), path);
    count += 1;
  }
  assert.equal(count, 31);
});

test("plugin transport preserves Headers and tuples and handles bodyless success", async t => {
  const service = createServer((request, response) => {
    if (request.url === "/empty") return response.writeHead(204).end();
    response.end(JSON.stringify([request.headers["x-fixture"], request.headers.accept]));
  });
  await new Promise(resolve => service.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => service.close(resolve)));
  const url = `http://127.0.0.1:${service.address().port}`;
  for (const headers of [new Headers({ "x-fixture": "value" }), [["x-fixture", "value"]], { "x-fixture": "value" }]) {
    assert.deepEqual(await fetchJson(url, { headers }), { status: 200, data: ["value", "application/json"] });
  }
  assert.deepEqual(await fetchJson(url + "/empty"), { status: 204, data: null });
  assert.deepEqual(await fetchJson(url, { method: "HEAD" }), { status: 200, data: null });
  await assert.rejects(fetchJson(url, { maxBytes: 4 }), /configured response limit/u);
});
