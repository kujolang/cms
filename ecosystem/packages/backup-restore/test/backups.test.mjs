import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const repo = process.env.CMS_REPO ?? fileURLToPath(new URL("../../../../", import.meta.url));

test("uses native CMS snapshots, checks evidence and restores only an explicit new destination", async t => {
  const local = await mkdtemp(join(tmpdir(), "cms-backups-"));
  t.after(() => rm(local, { recursive: true, force: true }));
  const db = join(local, "fixture.db");
  const backups = join(local, "backups");
  const target = join(local, "restore.db");
  await exec("sqlite3", [db, "CREATE TABLE entries(id INTEGER); INSERT INTO entries VALUES(7);"]);
  const invoke = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args], { env: { ...process.env, CMS_REPO: repo } })).stdout);
  const receipt = await invoke("backup", backups, db);
  const inventory = await invoke("inventory", backups);
  assert.deepEqual(inventory, { total: 1, inspected: 1, truncated: false, snapshots: [{state:"verified", ...receipt}] });
  assert.deepEqual((await invoke("preview", backups, receipt.name)).cms_tables, ["entries"]);
  await assert.rejects(invoke("recover", backups, receipt.name, target, "not-a-digest"));
  assert.equal((await invoke("recover", backups, receipt.name, target, receipt.sha256)).recovered, target);
  assert.equal(createHash("sha256").update(await readFile(target)).digest("hex"), receipt.sha256);
  assert.equal((await exec("sqlite3", [target, "SELECT id FROM entries;"])).stdout.trim(), "7");
  await assert.rejects(invoke("recover", backups, receipt.name, target, receipt.sha256), /new database file/u);
  await writeFile(join(backups, receipt.name), Buffer.from("changed"), { flag: "a" });
  await assert.rejects(invoke("verify", backups, receipt.name), /does not match/u);
  assert.deepEqual((await invoke("inventory", backups)).snapshots, [{ name: receipt.name, state: "unverified" }]);
  await writeFile(join(backups, "older.bak"), "independent invalid fixture", { mode: 0o600 });
  assert.equal((await invoke("inventory", backups, "1")).truncated, true);
  await assert.rejects(invoke("inventory", backups, "21"), /1 to 20/u);
});
