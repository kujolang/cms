import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evidenceReader } from "../src/evidence.mjs";

if (!process.env.DISPATCH_REPO) throw new Error("Use DISPATCH_REPO to select a reviewed local Dispatch checkout.");
const temp = await mkdtemp(join(tmpdir(), "agent-control-evidence-"));
const dispatchRoot = join(temp, "dispatch");
const runledgerRoot = join(temp, "ledger");
const runledger = process.env.RUNLEDGER_BIN ?? "runledger";
try {
  const prompt = join(temp, "private-prompt.md");
  await writeFile(prompt, "Fictional local fixture prompt that must not be projected.");
  const checkout = resolve(process.env.DISPATCH_REPO);
  execFileSync(process.env.KUJO_BIN ?? "kujo", [
    "run", "dispatch.kujo", "demo", "Agent Control Center review fixture",
    "--workflow-file", "examples/workflows/plugin-echo.json", "--input-json", '{"topic":"local fixture"}',
    "--plugin", "sample", "--allow-tools", "echo_tool", "--yes", "--non-interactive", "--output-root", dispatchRoot,
  ], { cwd: checkout, stdio: "pipe", timeout: 15_000, env: {
    ...process.env, DISPATCH_OFFLINE_FIXTURE: "true", DISPATCH_ALLOW_ANY_OUTPUT_ROOT: "true",
  } });
  const dispatch = (await readdir(dispatchRoot)).find((file) => /^run-[0-9]+-[0-9]+$/.test(file));
  assert.ok(dispatch);
  execFileSync(runledger, ["start", "--provider", "fixture", "--model", "local-fixture",
    "--task", "Agent control evidence", "--prompt", prompt, "--repo", temp, "--ledger", runledgerRoot],
  { cwd: temp, timeout: 15_000, stdio: "pipe" });
  const [ledgerArtifact] = await readdir(join(runledgerRoot, "runs"));
  const ledger = ledgerArtifact.replace(/\.json$/, "");
  execFileSync(runledger, ["correlate", ledger, "--dispatch-run", dispatch, "--ledger", runledgerRoot], { cwd: temp, stdio: "pipe" });
  execFileSync(runledger, ["finish", ledger, "--status", "pass", "--verdict", "Fictional fixture only", "--ledger", runledgerRoot],
    { cwd: temp, stdio: "pipe" });
  const read = evidenceReader({ dispatchRoot, runledgerRoot });
  const projected = await read({ dispatch: [dispatch], runledger: [ledger] });
  assert.equal(projected[0].status, "completed");
  assert.equal(projected[1].status, "pass");
  assert.equal(projected[1].dispatch_run_id, dispatch);
  assert.ok(projected.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)));
  assert.ok(!JSON.stringify(projected).includes(temp));
  assert.ok(!JSON.stringify(projected).includes("Fictional fixture only"));
  console.log("Agent Control Center projected actual offline Dispatch and RunLedger artifacts with correlation and detached digests.");
} finally { await rm(temp, { recursive: true, force: true }); }
