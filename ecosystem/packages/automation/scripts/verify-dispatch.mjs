import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchRunner } from "../src/dispatch.mjs";

if (!process.env.DISPATCH_REPO) throw new Error("Set DISPATCH_REPO to the reviewed local Dispatch checkout.");
const output = await mkdtemp(join(tmpdir(), "automation-dispatch-"));
try {
  const run = dispatchRunner({ root: process.env.DISPATCH_REPO, output, binary: process.env.KUJO_BIN });
  const id = randomUUID();
  const result = await run(id, ["missing_excerpt"]);
  assert.equal(result.status, "completed");
  assert.match(result.run_id, /^run-[0-9]+-[0-9]+$/);
  assert.deepEqual(await run(id, ["missing_excerpt"]), result);
  await assert.rejects(() => run(id, ["https://untrusted.test"]), /Invalid Dispatch review input/);
  console.log("Actual Dispatch ran the offline metadata observation and reused its matching report on replay.");
} finally {
  await rm(output, { recursive: true, force: true });
}
