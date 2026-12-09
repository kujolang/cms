import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fixtureCms, patch } from "../blueprints/fixture.mjs";

test("native custom-field migration pins a preview and moves typed values with revisions", {
  timeout: 45000,
}, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const model = await request("/v1/content-types", { payload: {
    type_key: "workshop", label: "Workshops", singular_label: "Workshop",
    supports: {
      media: true,
      custom_fields: { schema: "kujo.cms.custom-fields/v1", fields: {
        booking_open: { type: "boolean", required: true }, note: { type: "text" },
      } },
    },
  } });
  const content = await request("/v1/entries", { payload: {
    content_type_key: "workshop", slug: "winter-repair", title: "Winter Repair", body: "Public workshop details.",
    status: "published", meta: { cover: "workshop.webp", custom_fields: { booking_open: false, note: "Bring tools." } },
  } });
  const region = await request("/v1/entries", { payload: {
    content_type_key: "workshop", slug: "spring-repair", title: "Spring Repair", body: "Private workshop details.",
    status: "draft", meta: { cover: "spring.webp" },
  } });
  await request("/v1/auth/roles", { payload: {
    role_key: "content_migration_writer", name: "Content migration writer", permissions: ["cms.read", "cms.write"],
  } });
  const writer = await request("/v1/users", { payload: {
    role_key: "content_migration_writer", username: "migration-writer", email: "migration-writer@example.test",
    display_name: "Migration Writer", status: "active", password_hash: randomBytes(32).toString("hex"),
    password_salt: randomBytes(32).toString("hex"),
  } });
  const { session } = await request("/v1/auth/sessions", { payload: { user_id: writer.id } });

  const migration = "/v1/content-types/" + model.id + "/field-migration";
  const rename = { from: "booking_open", to: "registration_active" };
  async function submit(payload, expectedStatus, headers = { Authorization: "Bearer " + env.CMS_API_TOKEN }) {
    const response = await fetch(base + migration, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(data));
    return data.data;
  }
  await submit(rename, 401, {});
  await submit(rename, 403, { "X-CMS-Session": session.token });
  await submit({ from: "booking_open", to: "note" }, 409);
  const first = await submit(rename, 200);
  assert.equal(first.applied, false);
  assert.deepEqual([first.checked, first.affected], [2, 1]);
  assert.deepEqual(await submit(rename, 200), first);
  assert.equal((await request("/v1/entries/" + content.id)).meta_json, content.meta_json);

  // A new destination value is a conflict even on an entry without the source.
  await patch(base, env, "/v1/entries/" + region.id, {
    meta: { cover: "spring.webp", custom_fields: { registration_active: true } },
  });
  await submit({ ...rename, expected_plan: first.plan_sha256 }, 409);
  assert.equal((await request("/v1/content-types/" + model.id)).supports_json, model.supports_json);
  await patch(base, env, "/v1/entries/" + region.id, { meta: { cover: "updated.webp" } });
  await submit({ ...rename, expected_plan: first.plan_sha256 }, 409);
  const ready = await submit(rename, 200);
  assert.notEqual(ready.plan_sha256, first.plan_sha256);

  const replayHeaders = { Authorization: "Bearer " + env.CMS_API_TOKEN, "Idempotency-Key": "workshop-rename-v1" };
  const lock = { entry_id: content.id, session_id: "migration-fixture" };
  await request("/v1/entry-locks/acquire", { payload: lock });
  await submit({ ...rename, expected_plan: ready.plan_sha256 }, 409);
  await request("/v1/entry-locks/release", { payload: { ...lock, force: true } });

  const originalRevisions = (await request("/v1/entries/" + content.id + "/revisions")).items;
  function fixtureSql(sql) {
    execFileSync("python3", ["-c",
      "import sqlite3, sys; connection = sqlite3.connect(sys.argv[1]); connection.executescript(sys.argv[2]); connection.close()",
      join(scratch, "cms.db"), sql]);
  }
  fixtureSql("CREATE TRIGGER reject_migrated_model BEFORE UPDATE OF supports_json ON content_types BEGIN SELECT RAISE(ABORT, 'migration fixture'); END");
  await submit({ ...rename, expected_plan: ready.plan_sha256 }, 409);
  assert.equal((await request("/v1/entries/" + content.id)).meta_json, content.meta_json);
  assert.equal((await request("/v1/content-types/" + model.id)).supports_json, model.supports_json);
  assert.deepEqual((await request("/v1/entries/" + content.id + "/revisions")).items, originalRevisions);
  fixtureSql("DROP TRIGGER reject_migrated_model");

  const applied = await submit({ ...rename, expected_plan: ready.plan_sha256 }, 200, replayHeaders);
  assert.equal(applied.applied, true);
  const { idempotency, ...replayed } = await submit({ ...rename, expected_plan: ready.plan_sha256 }, 200, replayHeaders);
  assert.equal(idempotency?.replayed, true);
  assert.equal(idempotency?.action, "content_type.field_migration");
  assert.equal(idempotency?.target_id, String(model.id));
  assert.deepEqual(replayed, applied);
  const editedModel = await request("/v1/content-types/" + model.id);
  assert.deepEqual(JSON.parse(editedModel.supports_json), {
    media: true, custom_fields: { schema: "kujo.cms.custom-fields/v1", fields: {
      registration_active: { type: "boolean", required: true }, note: { type: "text" },
    } },
  });
  const entry = await request("/v1/entries/" + content.id);
  assert.deepEqual(JSON.parse(entry.meta_json), {
    cover: "workshop.webp", custom_fields: { registration_active: false, note: "Bring tools." },
  });
  assert.equal(entry.body, content.body);
  assert.equal(entry.status, content.status);
  assert.deepEqual(JSON.parse((await request("/v1/entries/" + region.id)).meta_json), { cover: "updated.webp" });
  const revisions = (await request("/v1/entries/" + content.id + "/revisions")).items;
  const migrationRevisions = revisions.filter(row => row.revision_note.startsWith("field_migration:"));
  assert.equal(migrationRevisions.length, 1);
  assert.equal(JSON.parse(migrationRevisions[0].meta_json).custom_fields.booking_open, false);

  const restore = await fetch(base + "/v1/entries/" + content.id + "/revisions/" + migrationRevisions[0].id + "/restore", {
    method: "POST", headers: { Authorization: "Bearer " + env.CMS_API_TOKEN },
  });
  assert.equal(restore.status, 409, await restore.text());
  assert.deepEqual((await request("/v1/entries/" + content.id + "/revisions")).items, revisions);

  const reverse = { from: rename.to, to: rename.from };
  const recovery = await submit(reverse, 200);
  await submit({ ...reverse, expected_plan: recovery.plan_sha256 }, 200);
  assert.deepEqual(JSON.parse((await request("/v1/entries/" + content.id)).meta_json), JSON.parse(content.meta_json));
});
