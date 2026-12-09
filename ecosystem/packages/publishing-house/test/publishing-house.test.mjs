import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cmsDraft, createFactoryReader } from "../src/factory.mjs";

const sum = value => createHash("sha256").update(value).digest("hex");
test("only a checked Factory package can yield a deterministic CMS draft", async t => {
  const factoryRoot = await mkdtemp(join(tmpdir(), "kujo-ph-test-"));
  t.after(() => rm(factoryRoot, { recursive: true, force: true }));
  const run = "fixture-campaign";
  const folder = join(factoryRoot, ".runtime", "runs", run);
  await Promise.all([mkdir(join(folder, "output"), { recursive: true }), mkdir(join(folder, "items"), { recursive: true })]);
  const article = "A fictional article awaiting editorial review.";
  await writeFile(join(folder, "output", "article.md"), article);
  const manifest = JSON.stringify({
    schema: "kujo.publishing-house-factory.package/v1", title: "Fixture campaign", status: "AWAITING_HUMAN_REVIEW",
    externalEffect: false, parentArticleSha256: sum(article),
    files: [{ path: "output/article.md", sha256: sum(article), bytes: Buffer.byteLength(article) }],
  });
  const sha256 = sum(manifest);
  await writeFile(join(folder, "output", "package.json"), manifest);
  await writeFile(join(folder, "items", "campaign.json"), '{"status":"approval_required"}');
  const commit = "1".repeat(40);
  const checked = createFactoryReader({ factoryRoot, factoryCommit: commit,
    verify: async (command, args) => {
      if (command === "git" && args[0] === "rev-parse") return { stdout: commit };
      if (command === "git" && args[0] === "diff") return { stdout: "" };
      assert.deepEqual(args, ["src/factory.py", "verify", run]);
      return { stdout: JSON.stringify({ ok: true, run, packageSha256: sha256 }) };
    },
  });
  const draft = cmsDraft(await checked({ run, sha256 }));
  assert.equal(draft.status, "draft");
  assert.equal(draft.body, article);
  assert.equal(draft.meta.publishing_house.package_sha256, sha256);
  await assert.rejects(checked({ run: "../outside", sha256 }), /run ID/u);
  await writeFile(join(folder, "output", "article.md"), "Changed.");
  await assert.rejects(checked({ run, sha256 }), /differ/u);
});
