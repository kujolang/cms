import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { promisify } from "node:util";

const launch = promisify(execFile);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const pin = /^[a-f0-9]{64}$/u;
const runId = /^[a-z0-9][a-z0-9-]{0,79}$/u;
const verifier = [
  "from pathlib import Path",
  "from runpy import run_path",
  "import sys",
  "verify = run_path(sys.argv[1])['verify_package']",
  "print(verify(Path(sys.argv[2])))",
].join("\n");
const text = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
export class FactoryError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function bounded(root, relative, maximum) {
  const path = join(root, relative);
  const actual = await realpath(path);
  if (path !== actual || !actual.startsWith(root + sep)) throw new FactoryError(409, "Factory artifact must be a contained regular file");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > maximum) throw new FactoryError(409, "Factory artifact exceeds its review boundary");
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset !== info.size) throw new FactoryError(409, "Factory artifact changed during review");
    return buffer.subarray(0, offset);
  } finally { await file.close(); }
}

export function createFactoryReader({ factoryRoot, factoryCommit, verify = launch }) {
  if (typeof factoryCommit !== "string" || !/^[a-f0-9]{40}$/u.test(factoryCommit)) throw new Error("Require a reviewed Factory source commit");
  async function command(file, args, cwd, maxBuffer = 64 * 1024) {
    return verify(file, args, { cwd, timeout: 15000, maxBuffer,
      env: { PATH: process.env.PATH, LANG: "C.UTF-8", GIT_NO_REPLACE_OBJECTS: "1" } });
  }

  async function verifyPinned(root, state, sha256) {
    const { stdout: current } = await command("git", ["rev-parse", "--show-toplevel", "HEAD"], root);
    const [repository, head] = current.trim().split("\n");
    if (repository !== root || head !== factoryCommit) throw new FactoryError(409, "Factory checkout differs from its approved commit");
    const { stdout: pinnedSource } = await command("git", ["cat-file", "blob", factoryCommit + ":src/common.py"], root, 256 * 1024);
    const temp = await mkdtemp(join(tmpdir(), "kujo-factory-verifier-"));
    try {
      const file = join(temp, "verifier.py");
      await writeFile(file, pinnedSource, { mode: 0o600, flag: "wx" });
      const { stdout } = await command("python3", ["-I", "-B", "-S", "-c", verifier, file, state], temp);
      if (stdout.trim() !== sha256) throw new FactoryError(409, "The canonical Factory artifact verifier did not verify the reviewed package");
    } finally { await rm(temp, { recursive: true, force: true }); }
  }
  return async ({ run, sha256 }) => {
    if (typeof run !== "string" || !runId.test(run) || typeof sha256 !== "string" || !pin.test(sha256)) {
      throw new FactoryError(400, "Provide a Factory run ID and its reviewed package digest");
    }
    try {
      const root = await realpath(factoryRoot);
      const relative = ".runtime/runs/" + run;
      const state = join(root, relative);
      if (await realpath(state) !== state) throw new FactoryError(409, "Factory run must be a contained directory");
      await verifyPinned(root, state, sha256);
      const manifestBytes = await bounded(root, relative + "/output/package.json", 2 * 1024 * 1024);
      const manifest = JSON.parse(text(manifestBytes));
      if (digest(manifestBytes) !== sha256 || manifest.schema !== "kujo.publishing-house-factory.package/v1" ||
          manifest.status !== "AWAITING_HUMAN_REVIEW" || manifest.externalEffect !== false ||
          typeof manifest.title !== "string" || manifest.title.trim().length < 2 || manifest.title.length > 180 ||
          !Array.isArray(manifest.files)) throw new FactoryError(409, "Factory does not describe a local human review candidate");
      const queue = JSON.parse(text(await bounded(root, relative + "/items/campaign.json", 512 * 1024)));
      if (queue.status !== "approval_required") throw new FactoryError(409, "Factory has not reached human review");
      const article = await bounded(root, relative + "/output/article.md", 256 * 1024);
      const record = manifest.files.find(item => item.path === "output/article.md");
      if (record?.sha256 !== digest(article) || record?.bytes !== article.length || manifest.parentArticleSha256 !== record.sha256) {
        throw new FactoryError(409, "Article bytes differ from the verified package");
      }
      return {
        title: manifest.title.trim(), body: text(article),
        provenance: { schema: "kujo.cms.publishing-handoff/v1", run, package_sha256: sha256,
          article_sha256: record.sha256, factory_commit: factoryCommit, factory_status: "approval_required" },
      };
    } catch (error) {
      if (error instanceof FactoryError) throw error;
      throw new FactoryError(409, "Factory package or pinned verifier is unavailable");
    }
  };
}

export function cmsDraft(candidate) {
  return {
    content_type_key: "article", slug: "factory-" + digest(candidate.provenance.run).slice(0, 24),
    title: candidate.title, body: candidate.body, status: "draft",
    meta: { publishing_house: candidate.provenance },
  };
}
