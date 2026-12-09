import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AutomationError, uuid } from "./contracts.mjs";

const run = promisify(execFile);
const workflow = fileURLToPath(new URL("../fixtures/dispatch-review.json", import.meta.url));
const safeCodes = new Set(["missing_excerpt", "long_title", "missing_description"]);

export function dispatchRunner({ root, output, binary = "kujo" }) {
  const checkout = resolve(root);
  const outputRoot = resolve(output);
  return async (id, issues) => {
    if (!uuid.test(id) || issues.some((code) => !safeCodes.has(code))) throw new Error("Invalid Dispatch review input.");
    const directory = join(outputRoot, id);
    const topic = "CMS review " + id + " " + (issues.join(",") || "no issues");
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const confine = await realpath(directory);
      if ((await realpath(outputRoot)) + "/" + id !== confine) throw new Error("Invalid Dispatch output directory.");
      const before = await completed(directory, topic);
      if (before) return before;
      await run(isAbsolute(binary) ? binary : "kujo", [
        "run", "dispatch.kujo", "demo", "CMS metadata review", "--workflow-file", workflow,
        "--input-json", JSON.stringify({ topic }), "--policy-profile", "staging", "--allow-tools", "timestamp_tool",
        "--yes", "--non-interactive", "--output-root", directory,
      ], {
        cwd: checkout, timeout: 20_000, maxBuffer: 128 * 1024, killSignal: "SIGKILL",
        env: { PATH: process.env.PATH, DISPATCH_OFFLINE_FIXTURE: "true", DISPATCH_ALLOW_ANY_CONFIG_PATH: "true",
          DISPATCH_ALLOW_ANY_OUTPUT_ROOT: "true" },
      });
      const after = await completed(directory, topic);
      if (!after) throw new Error("Missing Dispatch report.");
      return after;
    } catch {
      throw new AutomationError(503, "The local Dispatch review needs retry.");
    }
  };
}

async function completed(directory, topic) {
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length > 30) throw new Error("The review has too many artifacts.");
  for (const candidate of entries) {
    if (!candidate.isDirectory() || !/^run-[0-9]+-[0-9]+$/.test(candidate.name)) continue;
    const filename = join(directory, candidate.name, "report.json");
    let info;
    try { info = await lstat(filename); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (!info.isFile() || info.size > 128 * 1024) continue;
    const report = JSON.parse(await readFile(filename, "utf8"));
    if (report.schema_name === "dispatch-run-report" && report.run_status === "completed" &&
        report.run_id === candidate.name && report.topic === topic) return { run_id: report.run_id, status: "completed" };
  }
  return null;
}
