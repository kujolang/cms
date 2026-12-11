import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cmsDraft, createFactoryReader } from "../src/factory.mjs";
import { draftDigest, handoffs, handoffDraft, planHandoff, verifyHandoffReceipt } from "../src/handoffs.mjs";

const sum = value => createHash("sha256").update(value).digest("hex");

test("only pinned Factory Python verifies package bytes, even if the working source is edited", async t => {
  const factoryRoot = await mkdtemp(join(tmpdir(), "kujo-ph-test-"));
  t.after(() => rm(factoryRoot, { recursive: true, force: true }));
  const run = "fixture-campaign";
  const folder = join(factoryRoot, ".runtime", "runs", run);
  await Promise.all([mkdir(join(factoryRoot, "src")), mkdir(join(folder, "output"), { recursive: true }),
    mkdir(join(folder, "items"), { recursive: true })]);
  const git = (...args) => execFileSync("git", ["-C", factoryRoot, ...args], { encoding: "utf8", stdio: ["ignore","pipe","pipe"] }).trim();
  git("init", "-q");
  const verifier = join(factoryRoot, "src/common.py");
  await writeFile(verifier, [
    "import hashlib, json",
    "def verify_package(run):",
    "    manifest = (run / 'output/package.json').read_bytes()",
    "    article = (run / 'output/article.md').read_bytes()",
    "    if json.loads(manifest)['parentArticleSha256'] != hashlib.sha256(article).hexdigest():",
    "        raise ValueError('Article bytes differ')",
    "    return hashlib.sha256(manifest).hexdigest()",
  ].join("\n") + "\n");
  git("add", "src/common.py");
  git("-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "commit", "-qm", "Reviewed fixture verifier");
  const commit = git("rev-parse", "HEAD");
  await writeFile(verifier, "raise RuntimeError('Unreviewed worktree code must not execute')\n");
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
  const read = createFactoryReader({ factoryRoot, factoryCommit: commit });
  const draft = cmsDraft(await read({ run, sha256 }));
  assert.equal(draft.status, "draft");
  assert.equal(draft.body, article);
  assert.equal(draft.meta.publishing_house.package_sha256, sha256);
  await assert.rejects(read({ run: "../outside", sha256 }), /run ID/u);
  await assert.rejects(createFactoryReader({ factoryRoot, factoryCommit: "1".repeat(40) })({ run, sha256 }), /approved commit/u);
  await writeFile(join(folder, "output", "article.md"), "Changed.");
  await assert.rejects(read({ run, sha256 }), /unavailable/u);
});

test("durable handoff links prevent duplicates after rename or an ambiguous CMS creation", async t => {
  const folder = await mkdtemp(join(tmpdir(), "kujo-ph-handoff-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "handoff.sqlite");
  const origin = "https://fixture.example.test";
  const candidate = { title: "Fixture", body: "Draft text", provenance: {
    run: "fixture-run", package_sha256: "a".repeat(64), article_sha256: "b".repeat(64), factory_commit: "c".repeat(40),
  } };
  const draft = cmsDraft(candidate);
  const row = { id: 20, status: "draft", meta_json: JSON.stringify(draft.meta) };
  let attempts = 0;
  let legacy = false;
  const result = (body, status = 200) => ({ status, data: { ok: true, data: body } });
  const cms = async path => {
    if (path === "/v1/entries") { attempts++; return result(null, 503); }
    if (path.startsWith("/v1/entries/by-slug")) return result(null, 404);
    if (path.startsWith("/v1/entries?")) return result({ items: legacy ? [row] : [], pagination: { mode: "cursor", next_cursor: null } });
    if (path.endsWith("/20")) return result(row);
    throw new Error("Unexpected fixture path.");
  };
  let store = handoffs(file, origin);
  try {
    const plan=await planHandoff(draft,cms,store);
    assert.equal(plan.disposition,"unlinked");
    assert.deepEqual(plan.target,{slug:draft.slug,type:"article",status:"draft"});
    assert.equal(plan.expected_draft_sha256,draftDigest(draft));
    assert.notEqual(plan.expected_draft_sha256,draftDigest({...draft,title:"A different reviewed title"}));
    assert.equal(attempts,0);
    await assert.rejects(handoffDraft(draft, cms, store), /did not admit/u);
    store.close();
    store = handoffs(file, origin);
    await assert.rejects(handoffDraft(draft, cms, store), /already attempted/u);
    assert.equal((await planHandoff(draft,cms,store)).disposition,"reconciliation-required");
    assert.equal(attempts, 1);
    legacy = true;
    const adopted = await handoffDraft(draft, cms, store);
    assert.deepEqual(adopted, { id: 20, status: "draft", reused: true });
    legacy = false;
    assert.deepEqual(await handoffDraft(draft, cms, store), adopted);
    row.status = "published";
    const receipt = await verifyHandoffReceipt("fixture-run", cms, store);
    assert.deepEqual(receipt, { run:"fixture-run", sha256:"a".repeat(64), entry_id:20, status:"published", article_sha256:"b".repeat(64), factory_commit:"c".repeat(40) });
    assert.deepEqual((await planHandoff(draft,cms,store)).entry,receipt);
    await assert.rejects(planHandoff(draft,async () => result({...row,meta_json:JSON.stringify({
      publishing_house:{...draft.meta.publishing_house,article_sha256:"f".repeat(64)},
    })}),store), {status:409});
    await assert.rejects(verifyHandoffReceipt("fixture-run", async () => result(null,403),store), {status:404});
    await assert.rejects(verifyHandoffReceipt("different-run", cms, store), {status:404});
    await assert.rejects(verifyHandoffReceipt("fixture-run", async () => result({...row,meta_json:"{}"}),store), {status:409});
    await assert.rejects(handoffDraft(draft, cms, store), /non-draft/u);
    assert.equal(attempts, 1);
  } finally { store.close(); }
});

test("rejects duplicate and over-bound legacy catalog rows before creating a draft",async t=>{
  const folder=await mkdtemp(join(tmpdir(),"kujo-ph-limits-"));
  const store=handoffs(join(folder,"ledger.sqlite"),"https://fixture.example.test");
  t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true});});
  const draft=cmsDraft({title:"Fixture",body:"Draft text",provenance:{run:"fixture-run",package_sha256:"a".repeat(64)}});
  const page=(items,next_cursor)=>({status:200,data:{ok:true,data:{items,pagination:{mode:"cursor",next_cursor}}}});
  await assert.rejects(handoffDraft(draft,async path=>path.includes("by-slug") ? {status:404}:page([{id:1},{id:1}],null),store), /inconsistent handoff rows/u);
  await assert.rejects(handoffDraft(draft,async path=>path.includes("by-slug") ? {status:404}:page([{id:1}],2),store),
    /inconsistent handoff pagination/u);
  let cursor=0;
  await assert.rejects(handoffDraft(draft,async path=>path.includes("by-slug") ? {status:404}:page([{id:++cursor}],cursor),store), /inventory boundary/u);
  assert.equal(store.receipt("fixture-run"),undefined);
});
