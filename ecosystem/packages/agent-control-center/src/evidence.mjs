import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hash, json, object } from "./contracts.mjs";

const limit = 1024 * 1024;
const dispatchStates = new Set(["completed", "failed", "rejected", "cancelled", "aborted", "running", "paused", "interrupted", "needs_changes"]);
const ledgerStates = new Set(["pass", "partial", "fail", "abandoned", "in_progress"]);
const workflowId = /^[a-zA-Z0-9_-]{1,100}$/;
const time = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)?$/.test(value) ? value : null;
const number = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;

async function safeRead(root, segments) {
  const base = await realpath(resolve(root));
  const path = join(base, ...segments);
  if (await realpath(path) !== path) throw new Error("Unexpected evidence source.");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const meta = await handle.stat();
    if (!meta.isFile() || meta.size < 2 || meta.size > limit) throw new Error("Unexpected evidence file.");
    const bytes = Buffer.alloc(meta.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== meta.size) throw new Error("Evidence changed while being read.");
    const exact = bytes.subarray(0, offset);
    const value = json(exact);
    if (!object(value)) throw new Error("Unexpected evidence shape.");
    return { value, digest: hash(exact).toString("hex") };
  } finally { await handle.close(); }
}

export function evidenceReader({ dispatchRoot, runledgerRoot }) {
  return async function evidence(assignment, {source=null,offset=0,limit=20}={}) {
    const candidates = [
      ...(source!=="runledger"?assignment.dispatch.map(id=>({id,source:"dispatch"})):[]),
      ...(source!=="dispatch"?assignment.runledger.map(id=>({id,source:"runledger"})):[]),
    ].slice(offset,offset+limit);
    const records = [];
    for (const {id} of candidates.filter(item=>item.source==="dispatch")) {
      try {
        const { value, digest } = await safeRead(dispatchRoot, [id, "state.json"]);
        if (value.run_id !== id || value.schema_name !== "dispatch-run-state" ||
            ![1, 2].includes(value.schema_version) || value.artifact_contract_version !== 1 ||
            !dispatchStates.has(value.status) || !workflowId.test(value.workflow_id ?? "")) throw new Error("Unsupported Dispatch state.");
        records.push({ source: "dispatch", id, status: value.status, workflow: value.workflow_id,
          revision: number(value.revision), updated_at: time(value.updated_at), sha256: digest });
      } catch { records.push({ source: "dispatch", id, status: "unavailable" }); }
    }
    for (const {id} of candidates.filter(item=>item.source==="runledger")) {
      try {
        const { value, digest } = await safeRead(runledgerRoot, ["runs", id + ".json"]);
        if (value.id !== id || !ledgerStates.has(value.status)) throw new Error("Unsupported RunLedger receipt.");
        const related = value.correlation?.dispatch_run_id;
        records.push({ source: "runledger", id, status: value.status, updated_at: time(value.updated_at), sha256: digest,
          ...(assignment.dispatch.includes(related) && { dispatch_run_id: related }) });
      } catch { records.push({ source: "runledger", id, status: "unavailable" }); }
    }
    return records;
  };
}
