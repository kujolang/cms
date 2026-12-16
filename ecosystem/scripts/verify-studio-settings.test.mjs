import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, patch, repository } from "../blueprints/fixture.mjs";

test(
  "every pinned plugin exposes editable defaults and guards stale writes",
  { timeout: 240000 },
  async (t) => {
    const { base, env, request } = await fixtureCms(t);
    const root = join(repository, "ecosystem");
    const read = async (name) =>
      JSON.parse(await readFile(join(root, name), "utf8"));
    const plugins = (await read("mission.json")).missions.filter(
      (m) => m.kind === "plugin",
    );
    assert.equal(plugins.length, 50);
    for (const { release: r } of plugins) {
      await t.test(r.key, async () => {
        const receipt = await read(r.receipt);
        const bytes = await readFile(join(root, r.directory, receipt.artifact));
        const manifest = await read(
          join(r.directory, "..", "kujo-plugin.json"),
        );
        const { extension } = await request("/v1/extensions/packages/upload", {
          payload: {
            expected_kind: "plugin",
            expected_sha256: receipt.sha256,
            data_base64: bytes.toString("base64"),
          },
        });
        const path = "/v1/extensions/settings/plugin/" + extension.id;
        // Older installations can have server settings but no Studio defaults.
        if (r.key === "analytics") {
          const record = (await request("/v1/plugins?limit=100")).items.find(
            (item) => item.id === extension.id,
          );
          const config = JSON.parse(record.config_json);
          config.settings = { service_url: "https://example.test" };
          await patch(base, env, "/v1/plugins/" + extension.id, { config });
        }
        const before = await request(path);
        assert.ok(before.fields.length >= 2);
        assert.deepEqual(before.values, manifest.defaults);
        assert.ok(!before.fields.some((f) => f.key === "service_url"));
        const settings = {};
        for (const f of before.fields) {
          const current = before.values[f.key];
          settings[f.key] = f.choices
            ? f.choices.find((x) => x !== current)
            : f.type === "boolean"
              ? !current
              : current === f.max
                ? current - 1
                : current + 1;
        }
        const change = { settings, expected_revision: before.revision };
        await patch(base, env, path, change);
        const after = await request(path);
        assert.deepEqual(after.values, settings);
        const write = async (payload) => {
          const res = await fetch(base + path, {
            method: "PATCH",
            headers: {
              Authorization: "Bearer " + env.CMS_API_TOKEN,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
          });
          await res.body?.cancel();
          return res.status;
        };
        assert.equal(await write(change), 409);
        assert.equal(
          await write({
            expected_revision: after.revision,
            settings: { service_url: "https://example.test" },
          }),
          400,
        );
        assert.deepEqual((await request(path)).values, settings);
      });
    }
  },
);
