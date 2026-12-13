import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { test } from "node:test";
import { fixtureCms, install, patch } from "../blueprints/fixture.mjs";
import { createPageBuilder } from "../packages/page-builder/src/server.mjs";

test("P02 uses the real Content Blocks draft compose and revision route", { timeout: 45000 }, async t => {
  const { base, env, request } = await fixtureCms(t);
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const editor = "http://127.0.0.1:" + port;
  const service = createPageBuilder({ cmsOrigin: base, editorOrigin: editor });
  await new Promise(resolve => service.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => service.close(resolve)));
  const uploaded = await install(env, "page_builder", "page-builder", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(row => row.plugin_key === "page_builder");
  await patch(base, env, "/v1/plugins/" + uploaded.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: editor } },
  });
  const app = await fetch(editor);
  assert.match(await app.text(), /Page Builder/u);
  const user = await request("/v1/users", { payload: {
    username: "draft-fixture-editor", email: "draft-fixture@example.test", display_name: "Draft Editor", role_key: "super_admin", status: "active",
    password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  const untouchedBody = "    Initial editorial code block.\n";
  const draft = await request("/v1/entries", { payload: { content_type_key: "page", slug: "fixture-canvas",
    title: "Canvas fixture", status: "draft", body: untouchedBody, meta: { retained: true },
  } });
  async function call(body, expected = 200, id = draft.id) {
    const result = await fetch(editor + "/v1/drafts/" + id, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + token, ...(body && { "Content-Type": "application/json", Origin: editor }) },
    });
    const data = await result.json();
    assert.equal(result.status, expected, JSON.stringify(data));
    return data;
  }
  const before = await call();
  const blocks = { schema: "kujo.cms.blocks/v1", blocks: [{ type: "text", text: "A portable site block." }] };
  const input = { document: blocks, layout: "narrow", revision: before.revision };
  const after = await call(input);
  assert.ok(after.revision_id);
  await call(input, 409);
  const entry = await request("/v1/entries/" + draft.id);
  assert.equal(entry.status, "draft");
  assert.equal(entry.body, untouchedBody);
  assert.equal(JSON.parse(entry.meta_json).retained, true);
  assert.deepEqual(JSON.parse(entry.meta_json).blocks, blocks);

  const blocksOnly = await request("/v1/entries", { payload: { content_type_key: "page", slug: "blocks-only-canvas",
    title: "Blocks-only canvas", status: "draft" } });
  const empty = await call(undefined, 200, blocksOnly.id);
  const composed = await call({ document: blocks, layout: "standard", revision: empty.revision }, 200, blocksOnly.id);
  assert.ok(composed.revision_id);
  assert.equal((await request("/v1/entries/" + blocksOnly.id)).body, "");

  const large = { ...blocks, blocks: Array.from({ length: 9 }, () => ({ type: "text", text: "界".repeat(8000) })) };
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 128 * 1024);
  const largeSave = await call({ document: large, layout: "wide", revision: composed.revision }, 200, blocksOnly.id);
  assert.deepEqual(largeSave.document, large);
  await call({ document: large, layout: "wide", revision: "x".repeat(768 * 1024) }, 413, blocksOnly.id);
});
