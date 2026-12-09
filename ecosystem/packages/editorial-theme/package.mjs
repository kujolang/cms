import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { kitPath } from "./kit.mjs";

const result = spawnSync("python3", [fileURLToPath(new URL("package.py", kitPath))], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
