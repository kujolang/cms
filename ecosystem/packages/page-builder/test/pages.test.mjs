import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as reservePort } from "node:net";
import { createPageBuilder } from "../src/server.mjs";
import { test } from "node:test";
import { pageEditor } from "../src/pages.mjs";

const document = { schema: "kujo.cms.blocks/v1", blocks: [{ type: "heading", level: 2, text: "New heading" }] };
test("draft saves create CMS revisions, preserve meta and reject stale or unsafe blocks", async () => {
  let entry = { id: 4, title: "Fixture draft", status: "draft", updated_at: "fixed-version",
    meta_json: '{"existing":{"untouched":true}}' };
  let writes = 0;
  const editor = pageEditor(async (path, method, payload) => {
    if (path === "/v1/entries/4") return entry;
    assert.equal(method, "PATCH");
    assert.equal(payload.expected_updated_at, "fixed-version");
    assert.deepEqual(payload.entry.meta.existing, { untouched: true });
    entry = { ...entry, meta_json: JSON.stringify(payload.entry.meta) };
    return { entry, revision: { id: ++writes } };
  });
  const initial = await editor.get(4);
  const invalid = { ...document, blocks: [{ type: "button", label: "Untrusted", href: "javascript:void(0)" }] };
  await assert.rejects(editor.save(4, { revision: initial.revision, document: invalid, layout: "narrow" }), /HTTPS/u);
  const written = await editor.save(4, { revision: initial.revision, document, layout: "narrow" });
  assert.equal(written.revision_id, 1);
  await assert.rejects(editor.save(4, { revision: initial.revision, document, layout: "narrow" }), /changed/u);
  assert.equal((await editor.save(4, { revision: written.revision, document, layout: "narrow" })).saved, false);
  entry.status = "published";
  await assert.rejects(editor.get(4), /CMS draft/u);
});

test("an existing malformed block draft opens for explicit repair and preserves prose and metadata", async () => {
  let entry = { id: 4, title: "Fixture draft", body: "Existing prose", status: "draft", updated_at: "fixed",
    meta_json: '{"blocks":{"schema":"legacy","blocks":[]},"flags":{"keep":true}}' };
  const original = entry.meta_json;
  let writes = 0;
  const editor = pageEditor(async (path, method, payload) => {
    if (!method) return entry;
    assert.deepEqual(payload.entry.meta.flags, { keep: true });
    entry = { ...entry, meta_json: JSON.stringify(payload.entry.meta) };
    return { entry, revision: { id: ++writes } };
  });
  const opened = await editor.get(4);
  assert.equal(opened.repair_required, true);
  assert.deepEqual(opened.document.blocks, []);
  assert.equal(entry.meta_json, original);
  assert.equal(writes, 0);
  const replacement = await editor.save(4, { revision: opened.revision, document: opened.document, layout: "standard" });
  assert.equal(replacement.saved, true);
  assert.equal(replacement.repair_required, undefined);
  assert.equal(entry.body, "Existing prose");
  await assert.rejects(editor.save(4, { revision: opened.revision, document, layout: "standard" }), { status: 409 });
});

function draftFixture(overrides = {}) {
  let row = { id: 9, title: "Draft", status: "draft", updated_at: "same-clock-tick", body: "Prose", ...overrides };
  const writes = [];
  const editor = pageEditor(async (path, method, data) => {
    if (!method) return row;
    writes.push(data);
    row = { ...row, meta_json: JSON.stringify(data.entry.meta) };
    return { entry: row, revision: { id: writes.length } };
  });
  return { editor, writes, change: patch => { row = { ...row, ...patch }; } };
}

test("same-timestamp prose edits invalidate the opened draft token", async () => {
  const f = draftFixture();
  const opened = await f.editor.get(9);
  f.change({ body: "Edited elsewhere" });
  await assert.rejects(f.editor.save(9, { revision: opened.revision, document, layout: "wide" }), { status: 409 });
  assert.equal(f.writes.length, 0);
});

test("write supplies the native content guard so changing state after validation can reject the commit", async () => {
  const row = { id: 9, title: "Draft", status: "draft", updated_at: "same", body: "Current" };
  const editor = pageEditor(async (path, method, payload) => {
    if (!method) return row;
    assert.match(payload.expected_entry_sha256, /^[a-f0-9]{64}$/u);
    assert.equal(payload.expected_updated_at, "same");
    throw Object.assign(new Error("Native guard raced"), { status: 409 });
  });
  const opened = await editor.get(9);
  await assert.rejects(editor.save(9, { revision: opened.revision, document, layout: "wide" }), /raced/u);
});

test("JSON member order does not create a new composition revision", async () => {
  const f = draftFixture({ meta_json: JSON.stringify({ blocks: document }) });
  const opened = await f.editor.get(9);
  const reordered = { blocks: [{ text: "New heading", type: "heading", level: 2 }], schema: document.schema };
  assert.equal((await f.editor.save(9, { revision: opened.revision, document: reordered, layout: "standard" })).saved, false);
  assert.equal(f.writes.length, 0);
});

test("composition maintains sibling page-builder settings when editing layout", async () => {
  const f = draftFixture({ meta_json: '{"page_builder":{"layout":"wide","future_setting":{"keep":true}}}' });
  const opened = await f.editor.get(9);
  assert.equal((await f.editor.save(9, { revision: opened.revision, document, layout: "narrow" })).layout, "narrow");
  assert.deepEqual(f.writes[0].entry.meta.page_builder, { layout: "narrow", future_setting: { keep: true } });
});

test("malformed root metadata yields a repair conflict without overwriting it", async () => {
  for (const meta_json of ["{truncated", "[]", "null"]) {
    const f = draftFixture({ meta_json });
    await assert.rejects(f.editor.get(9), { status: 409 });
    await assert.rejects(f.editor.save(9, { revision: "wrong", document, layout: "wide" }), { status: 409 });
    assert.equal(f.writes.length, 0);
  }
});

test("two authors can save different drafts without bypassing the same-draft guard", { timeout: 8000 }, async t => {
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  const listen = async (server, port = 0) => {
    await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
    t.after(() => {
      release.resolve();
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    });
    return "http://127.0.0.1:" + server.address().port;
  };
  const upstream = await listen(createServer(async (request, response) => {
    const entry = { id: Number(request.url.split("/")[3]), title: "Draft", status: "draft", updated_at: "fixed" };
    let data = entry;
    if (request.url === "/v1/auth/me") data = { authenticated: true, user: { status: "active", permissions: ["entries.write"] } };
    if (request.url === "/v1/extensions/catalog") data = { plugins: [{ status: "active", manifest: { key: "page_builder" } }] };
    if (request.method === "PATCH") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const update = JSON.parse(Buffer.concat(chunks));
      if (entry.id === 1) {
        waiting.resolve();
        await release.promise;
      }
      data = { entry: { ...entry, meta_json: JSON.stringify(update.entry.meta) }, revision: { id: entry.id } };
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, data }));
  }));

  const socket = reservePort();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const editor = await listen(createPageBuilder({ cmsOrigin: upstream, editorOrigin: "http://127.0.0.1:" + port }), port);
  const headers = { Authorization: "Bearer cms_session_" + "a".repeat(64), "Content-Type": "application/json" };
  const getRevision = async (id) => (await (await fetch(editor + "/v1/drafts/" + id, { headers })).json()).revision;
  const save = (id, revision) => fetch(editor + "/v1/drafts/" + id, { method: "POST", headers,
    body: JSON.stringify({ revision, document, layout: "wide" }) });
  const [firstRevision, secondRevision] = await Promise.all([getRevision(1), getRevision(2)]);
  const first = save(1, firstRevision);
  try {
    await waiting.promise;
    assert.equal((await save(1, firstRevision)).status, 409);
    assert.equal((await save(2, secondRevision)).status, 200);
  } finally { release.resolve(); }
  assert.equal((await first).status, 200);
});

test("an explicitly null block document requires repair even when the replacement canvas is empty", async () => {
  const fixture = draftFixture({ meta_json: '{"blocks":null,"retained":true}' });
  const opened = await fixture.editor.get(9);
  assert.equal(opened.repair_required, true);
  const saved = await fixture.editor.save(9, { document: opened.document, layout: opened.layout, revision: opened.revision });
  assert.equal(saved.saved, true);
  assert.deepEqual(fixture.writes[0].entry.meta.blocks, { schema: document.schema, blocks: [] });
  assert.equal(fixture.writes[0].entry.meta.retained, true);
});

test("draft reads and compose receipts must identify the requested entry", async () => {
  const draft = { id: 4, title: "Fixture draft", status: "draft", updated_at: "fixed", meta_json: "{}" };
  let entry = { ...draft, id: 5 };
  let writes = 0;
  const editor = pageEditor(async (_path, method) => {
    if (!method) return entry;
    writes += 1;
    return { entry: { ...draft, id: 5 }, revision: { id: 1 } };
  });
  await assert.rejects(editor.get("4"), { status: 503 });
  entry = draft;
  const { revision } = await editor.get("4");
  const change = { revision, document, layout: "narrow" };
  entry = { ...draft, id: 5 };
  await assert.rejects(editor.save("4", change), { status: 503 });
  assert.equal(writes, 0);
  entry = draft;
  await assert.rejects(editor.save("4", change), { status: 503 });
  assert.equal(writes, 1);
});
