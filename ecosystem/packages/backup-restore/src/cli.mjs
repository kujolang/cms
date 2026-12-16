import { constants, opendirSync } from "node:fs";
import { link, lstat, mkdir, mkdtemp, open, readdir, realpath, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const fileName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,149}\.bak$/u;
class VerificationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function operatorPath(value) {
  if (typeof value !== "string" || !isAbsolute(value) || /['\r\n\u0000]/u.test(value)) throw new Error("Supply absolute operator paths");
  return resolve(value);
}
function privateOwner(info) {
  return info.uid === process.getuid() && !(info.mode & 0o077);
}
async function rootDirectory(value) {
  const root = operatorPath(value);
  await mkdir(root, { mode: 0o700, recursive: true });
  const info = await lstat(root);
  if (!info.isDirectory() || !privateOwner(info)) throw new Error("Backup directory must be private and owned by the operator");
  return realpath(root);
}
async function native(command, args, env = process.env) {
  const result = await run(command, args, { env, timeout: 120000, maxBuffer: 256 * 1024 });
  return result.stdout;
}

async function snapshotDigest(path) {
  const data = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const properties = await data.stat();
    if (!properties.isFile() || !privateOwner(properties)) throw new Error("Snapshot must be private and operator-owned");
    const sum = createHash("sha256");
    let bytes = 0;
    for await (const buffer of data.createReadStream({ autoClose: false })) {
      bytes += buffer.length;
      if (bytes > properties.size) throw new VerificationError("snapshot_changed", "Snapshot changed during hashing");
      sum.update(buffer);
    }
    const after = await data.stat();
    if (bytes !== properties.size || after.size !== bytes || after.mtimeMs !== properties.mtimeMs || after.ctimeMs !== properties.ctimeMs) {
      throw new VerificationError("snapshot_changed", "Snapshot changed during hashing");
    }
    return { sha256: sum.digest("hex"), bytes };
  } finally { await data.close(); }
}

async function verify(root, name) {
  if (typeof name !== "string" || !fileName.test(name)) throw new Error("Provide a plain backup filename");
  const snapshot = join(root, name);
  const metadata = await open(snapshot + ".manifest.txt", constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const info = Object.create(null);
  try {
    const file = await metadata.stat();
    if (!file.isFile() || file.uid !== process.getuid()) throw new VerificationError("receipt_format", "A regular operator-owned receipt is required");
    const bytes = Buffer.alloc(16_385);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await metadata.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size === bytes.length) throw new VerificationError("receipt_format", "Backup receipt exceeds 16 KiB");
    let contents;
    try { contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)); }
    catch { throw new VerificationError("receipt_format", "Backup receipt is not valid UTF-8"); }
    for (const line of contents.split("\n")) {
      const separator = line.indexOf("=");
      if (separator < 1) continue;
      const key = line.slice(0, separator);
      if (Object.hasOwn(info, key)) throw new VerificationError("receipt_format", "Backup receipt contains a duplicate field");
      info[key] = line.slice(separator + 1);
    }
  } finally { await metadata.close(); }
  const expected = info.sha256;
  if (!/^[a-f0-9]{64}$/u.test(expected ?? "") || info.integrity_check !== "ok") throw new VerificationError("receipt_format", "Backup integrity receipt is missing");
  if (info.backup_db && basename(info.backup_db) !== name) throw new VerificationError("receipt_identity", "Backup receipt belongs to another snapshot name");
  const verified = await snapshotDigest(snapshot);
  if (verified.sha256 !== expected) throw new VerificationError("digest_mismatch", "Snapshot does not match its receipt");
  const result = await native("sqlite3", ["-readonly", snapshot, "PRAGMA quick_check;"]);
  if (result.trim() !== "ok") throw new VerificationError("sqlite_integrity", "SQLite quick check did not pass");
  return { name, ...verified, recorded_at: info.created_at_utc ?? null };
}

async function inventory(root, limit, diagnostics = false) {
  const stamp = name => /\.(\d{8}_\d{6})\.\d+\.bak$/u.exec(name)?.[1] ?? "";
  const compare = (left, right) => right.stamp.localeCompare(left.stamp, "en") || right.name.localeCompare(left.name, "en");
  const names = [];
  let total = 0;
  const directory = opendirSync(root, { bufferSize: 128 });
  try {
    for (let entry; (entry = directory.readSync()) !== null;) {
      if (!fileName.test(entry.name)) continue;
      total++;
      const item = { name: entry.name, stamp: stamp(entry.name) };
      if (names.length === limit && compare(item, names.at(-1)) >= 0) continue;
      names.push(item);
      names.sort(compare);
      if (names.length > limit) names.pop();
    }
  } finally { directory.closeSync(); }
  const snapshots = [];
  for (const { name } of names) {
    try { snapshots.push({ state: "verified", ...await verify(root, name) }); }
    catch (error) {
      const reason = error instanceof VerificationError ? error.code : error.code === "ENOENT" ? "file_missing" : "unavailable";
      snapshots.push({ name, state: "unverified", ...(diagnostics && { reason }) });
    }
  }
  return { total, inspected: snapshots.length, truncated: snapshots.length < total, snapshots };
}

async function snapshot(root, repository, source) {
  const path = operatorPath(source);
  if (!(await lstat(path)).isFile() || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,75}$/u.test(basename(path))) {
    throw new Error("Select a regular source database with a portable basename");
  }
  const stdout = await native("bash", [join(operatorPath(repository), "scripts/backup-db.sh"), path], {
    ...process.env, CMS_BACKUP_DIR: root,
  });
  const record = stdout.split("\n").find(line => line.startsWith("Backup completed: "));
  if (!record) throw new Error("Native backup did not report a snapshot");
  return verify(root, basename(record.slice("Backup completed: ".length)));
}

async function restoreVerified(root, name, staged, digest) {
  await native("bash", [join(operatorPath(process.env.CMS_REPO), "scripts/restore-db.sh"), join(root, name), staged]);
  if ((await snapshotDigest(staged)).sha256 !== digest) throw new Error("Recovered snapshot does not match the confirmed SHA-256");
}

const [command, folder, first, second, ...remaining] = process.argv.slice(2);
try {
  process.umask(0o077);
  if (!folder || remaining.length > 1) throw new Error("Usage: npm run cli -- list|inventory|check|verify|preview|drill|backup|watch|recover BACKUP_DIRECTORY [arguments]");
  const root = await rootDirectory(folder);
  let result;
  if (command === "list" && !first) {
    result = { names: (await readdir(root)).filter(name => fileName.test(name)).sort().reverse() };
  } else if (command === "inventory" && !second) {
    if (first !== undefined && !/^(?:[1-9]|1[0-9]|20)$/u.test(first)) throw new Error("Inventory limit must be 1 to 20");
    result = await inventory(root, Number(first ?? 5));
  } else if (command === "check" && remaining.length === 0) {
    const minimum = Number(first ?? "1");
    const maxAgeHours = Number(second ?? "24");
    if (!/^(?:[1-9]|1[0-9]|20)$/u.test(first ?? "1") || !/^[1-9][0-9]{0,3}$/u.test(second ?? "24") || maxAgeHours > 8760) {
      throw new Error("Use a minimum of 1 to 20 verified backups and a maximum age of 1 to 8760 hours");
    }
    const evidence = await inventory(root, 20, true);
    const time = Date.now();
    const verified = evidence.snapshots.filter(snapshot => snapshot.state === "verified");
    const recent = verified.filter(snapshot => {
      const recorded = Date.parse(snapshot.recorded_at ?? "");
      return recorded <= time && time - recorded <= maxAgeHours * 3600000;
    }).length;
    const passed = recent >= minimum;
    result = { scope: "cms_database", excluded: ["media_files", "connector_stores", "external_services"], passed, minimum, max_age_hours: maxAgeHours, verified: verified.length, recent, ...evidence };
    if (!passed) process.exitCode = 2;
  } else if (command === "backup" && first && !second) {
    result = await snapshot(root, process.env.CMS_REPO, first);
  } else if (command === "verify" && first && !second) {
    result = await verify(root, first);
  } else if (command === "preview" && first && !second) {
    const verified = await verify(root, first);
    const tables = await native("sqlite3", ["-readonly", join(root, first),
      "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('entries','themes','plugins','users') ORDER BY name;"]);
    result = { ...verified, cms_tables: tables.trim().split("\n").filter(Boolean) };
  } else if (command === "drill" && first && !second) {
    const verified = await verify(root, first);
    const scratch = await mkdtemp(join(root, ".drill-"));
    try {
      const staged = join(scratch, "verification.sqlite");
      await restoreVerified(root, first, staged, verified.sha256);
      const check = await native("sqlite3", ["-readonly", staged, "PRAGMA integrity_check;"]);
      if (check.trim() !== "ok") throw new Error("Restored database failed integrity verification");
      const names = await native("sqlite3", ["-readonly", staged,
        "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('entries','users','plugins','themes','media') ORDER BY name;"]);
      const tables = names.trim().split("\n").filter(Boolean);
      if (!tables.includes("entries")) throw new Error("Restored database has no CMS entries table");
      result = { scope:"cms_database", excluded:["media_files","connector_stores","external_services"],
        restored:true, sha256:verified.sha256, cms_tables:tables, checked_at:new Date().toISOString() };
    } finally {
      await rm(scratch, {recursive:true, force:true});
    }
  } else if (command === "recover" && first && second && remaining[0]) {
    const verified = await verify(root, first);
    if (verified.sha256 !== remaining[0]) throw new Error("Confirm recovery with the exact verified SHA-256");
    const target = operatorPath(second);
    if (target === root || target.startsWith(root + "/")) throw new Error("Select a new file outside the backup directory");
    const parent = await realpath(dirname(target));
    if (parent === root || parent.startsWith(root + "/")) throw new Error("Select a new file outside the backup directory");
    const destination = join(parent, basename(target));
    const targetExists = await lstat(destination).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (targetExists) throw new Error("Recovery target must be a new database file");
    const recovery = await mkdtemp(join(parent, ".recover-"));
    try {
      const staged = join(recovery, "verified.sqlite");
      await restoreVerified(root, first, staged, verified.sha256);
      await link(staged, destination);
    } finally {
      await rm(recovery, { recursive: true, force: true });
    }
    result = { recovered: target, sha256: verified.sha256 };
  } else if (command === "watch" && first && /^[1-9]\d{0,4}$/u.test(second ?? "")) {
    const minutes = Number(second);
    if (minutes < 15 || minutes > 10080) throw new Error("Backup interval must be 15 to 10080 minutes");
    const stop = new AbortController();
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop.abort());
    while (!stop.signal.aborted) {
      console.log(JSON.stringify(await snapshot(root, process.env.CMS_REPO, first)));
      await pause(minutes * 60_000, undefined, { signal: stop.signal }).catch(error => {
        if (error.name !== "AbortError") throw error;
      });
    }
  } else throw new Error("Invalid backup operation or arguments");
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
