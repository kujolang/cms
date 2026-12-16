import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";

test("P10 previews a portable file, safely creates real CMS drafts and replays its import receipt", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const upload = await install(env, "content_importer", "content-importer", "plugin");
  const { createContentImporter } = await import(pathToFileURL(join(upload.storage.install_root, "src/server.mjs")));
  const service = await listen(t, createContentImporter({ cmsOrigin: base }));
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "content_importer");
  await patch(base, env, "/v1/plugins/" + upload.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  const actor = await request("/v1/users", { payload: { username: "fixture-importer", email: "fixture-importer@example.test", display_name: "Fixture Importer",
    role_key: "super_admin", status: "active", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: actor.id } })).session.token;
  const wxr = join(scratch, "wordpress.xml");
  await writeFile(wxr, `<rss xmlns:wp="http://wordpress.org/export/1.2/"
    xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
    <channel><item><title>Fixture article</title><content:encoded>Source content.</content:encoded>
      <excerpt:encoded>Short source excerpt.</excerpt:encoded><wp:post_name>fixture-import-article</wp:post_name>
      <wp:post_type>post</wp:post_type></item></channel></rss>`);
  const normalizer = fileURLToPath(new URL("../packages/content-importer/scripts/normalize.py", import.meta.url));
  const document = JSON.parse(execFileSync("python3", [normalizer, "wordpress", wxr]));
  async function call(route, body, status, auth = token) {
    const response = await fetch(service + route, { method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "Application/JSON ; Charset=UTF-8", ...(auth && { Authorization: "Bearer " + auth }) },
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  await call("/v1/preview", document, 401, null);
  const plan = await call("/v1/preview", document, 200);
  assert.equal(plan.operations[0].operation, "create");
  const path = "/v1/entries/by-slug/article/fixture-import-article";
  assert.equal(await request(path, { missing: true }), null);
  await call("/v1/apply", { document, reviewed_plan: "0".repeat(64) }, 409);
  const input = { document, reviewed_plan: plan.plan };
  await call("/v1/progress", input, 401, null);
  assert.equal((await call("/v1/progress",input,200)).resumable,true);
  const receipt = await call("/v1/apply", input, 200);
  const progress = await call("/v1/progress",input,200);
  assert.equal(progress.complete,true);
  assert.equal(progress.records[0].id,receipt.receipts[0].id);
  assert.doesNotMatch(JSON.stringify(progress),/Source content/);
  assert.equal(receipt.receipts[0].operation, "create");
  assert.equal((await call("/v1/apply", input, 200)).receipts[0].operation, "reused");
  const draft = await request(path);
  assert.equal(draft.status, "draft");
  assert.equal(draft.body, "Source content.");
  assert.equal(draft.excerpt, "Short source excerpt.");
  const publicView = await fetch(base + path);
  assert.equal(publicView.status, 404);
  await publicView.body.cancel();
});
