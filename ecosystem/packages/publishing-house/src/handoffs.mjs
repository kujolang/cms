import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FactoryError } from "./factory.mjs";

export function handoffs(path, cmsOrigin) {
  if (typeof path !== "string" || !path.length) throw new Error("Configure a private persistent Publishing House database.");
  const file = resolve(path);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(file, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077) throw new Error("Use a private SQLite file.");
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS sites (id INTEGER PRIMARY KEY CHECK(id=1), origin TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS handoffs (run TEXT PRIMARY KEY, digest TEXT NOT NULL, entry_id INTEGER UNIQUE);
  `);
  db.prepare("INSERT OR IGNORE INTO sites VALUES (1,?)").run(cmsOrigin);
  if (db.prepare("SELECT origin FROM sites WHERE id=1").get().origin !== cmsOrigin) {
    db.close();
    throw new Error("Publishing House state is bound to a different CMS origin.");
  }

  const select = db.prepare("SELECT * FROM handoffs WHERE run=?");
  const insert = db.prepare("INSERT OR IGNORE INTO handoffs VALUES (?,?,NULL)");
  const update = db.prepare("UPDATE handoffs SET entry_id=? WHERE run=? AND digest=? AND (entry_id IS NULL OR entry_id=?)");
  const remove = db.prepare("DELETE FROM handoffs WHERE run=? AND digest=? AND entry_id IS NULL");

  function scoped(run, digest) {
    const row = select.get(run);
    if (row && row.digest !== digest) throw new FactoryError(409, "This Factory run is linked to another package digest.");
    return row;
  }
  return {
    lookup: scoped,
    receipt: run => select.get(run),
    reserve(run, digest) {
      if (insert.run(run, digest).changes) return true;
      scoped(run, digest);
      return false;
    },
    link(run, digest, id) {
      if (!Number.isSafeInteger(id) || id < 1) throw new FactoryError(503, "CMS did not return a valid entry ID.");
      insert.run(run, digest);
      try {
        if (!update.run(id, run, digest, id).changes) throw new FactoryError(409, "This Factory run is linked to another entry.");
      } catch (error) {
        if (error.errcode === 2067) throw new FactoryError(409, "This CMS entry is already linked to another Factory run.");
        throw error;
      }
    },
    release: (run, digest) => remove.run(run, digest),
    close: () => db.close(),
  };
}

function provenance(row) {
  try { return JSON.parse(row?.meta_json ?? "{}")?.publishing_house; }
  catch { return null; }
}

export const draftDigest = draft => createHash("sha256").update(JSON.stringify(draft)).digest("hex");

export async function verifyHandoffReceipt(run, cms, registry) {
  const link = registry.receipt(run);
  if (!link?.entry_id) throw new FactoryError(404, "Handoff receipt was not found");
  const reply = await cms("/v1/entries/" + link.entry_id);
  if ([401,403,404].includes(reply.status)) throw new FactoryError(404, "Handoff receipt was not found");
  if (reply.status !== 200 || reply.data?.ok !== true) throw new FactoryError(503, "CMS could not verify the handoff receipt");
  const row = reply.data.data;
  const evidence = provenance(row);
  if (row?.id !== link.entry_id || evidence?.run !== run || evidence.package_sha256 !== link.digest ||
      !/^[a-f0-9]{64}$/u.test(evidence.article_sha256??"") || !/^[a-f0-9]{40}$/u.test(evidence.factory_commit??"") ||
      !["draft", "scheduled", "published", "archived"].includes(row.status)) throw new FactoryError(409, "The linked CMS entry provenance changed");
  return { run, sha256: link.digest, entry_id: row.id, status: row.status,
    article_sha256:evidence.article_sha256, factory_commit:evidence.factory_commit };
}

export async function planHandoff(draft,cms,registry) {
  const {run,package_sha256,article_sha256,factory_commit}=draft.meta.publishing_house;
  const prior=registry.lookup(run,package_sha256);
  const linked=prior?.entry_id ? await verifyHandoffReceipt(run,cms,registry) : null;
  if (linked && (linked.article_sha256!==article_sha256 || linked.factory_commit!==factory_commit)) {
    throw new FactoryError(409,"The linked CMS entry differs from the reviewed Factory evidence");
  }
  return { run, sha256:package_sha256, expected_draft_sha256:draftDigest(draft), target:{slug:draft.slug,type:draft.content_type_key,status:draft.status},
    disposition:linked ? "linked" : prior ? "reconciliation-required" : "unlinked", ...(linked && {entry:linked}) };
}

function asDraft(row, reviewed) {
  const source = provenance(row);
  if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || row.status !== "draft" || !source ||
      ["run", "package_sha256", "article_sha256", "factory_commit"].some((key) => source[key] !== reviewed[key])) {
    throw new FactoryError(409, "CMS already has a different or non-draft entry for this Factory run.");
  }
  return row;
}

async function findLegacy(cms, draft) {
  const lookup = await cms("/v1/entries/by-slug/article/" + draft.slug);
  if (![200, 404].includes(lookup.status)) throw new FactoryError(503, "CMS could not verify the canonical handoff slug.");
  const reviewed = draft.meta.publishing_house;
  let candidate = lookup.status === 200 ? asDraft(lookup.data?.data, reviewed) : null;

  // Migrate pre-ledger imports, including canonically reviewed drafts later
  // renamed in CMS. Ask only for the metadata needed to bind their provenance.
  const signal = AbortSignal.timeout(10_000);
  const query = "/v1/entries?content_type=article&pagination=cursor&sort_by=id&sort_dir=asc&limit=100&fields=id,status,meta_json";
  let cursor = 0;
  let inspected = 0;
  for (let index=0;index<50;index++) {
    const result = await cms(query + (cursor ? "&cursor=" + cursor : ""), undefined, undefined, signal);
    const page = result.data?.data;
    if (result.status !== 200 || result.data?.ok !== true || !Array.isArray(page?.items) || page.items.length>100 ||
        page.pagination?.mode !== "cursor") throw new FactoryError(503, "CMS could not check legacy handoff provenance.");
    for (const row of page.items) {
      if (!Number.isSafeInteger(row?.id) || row.id<=inspected) throw new FactoryError(503,"CMS returned inconsistent handoff rows.");
      inspected=row.id;
      if (provenance(row)?.run !== reviewed.run) continue;
      if (candidate && candidate.id !== row.id) throw new FactoryError(409, "CMS has multiple existing entries for this Factory run.");
      candidate = asDraft(row, reviewed);
    }
    const next = page.pagination.next_cursor;
    if (next === null) return candidate;
    if (!Number.isSafeInteger(next) || next <= cursor || next !== inspected || page.items.length === 0) {
      throw new FactoryError(503, "CMS returned inconsistent handoff pagination.");
    }
    cursor = next;
  }
  throw new FactoryError(503,"Legacy handoff search exceeded the reviewed inventory boundary.");
}

export async function handoffDraft(draft, cms, registry) {
  const reviewed = draft.meta.publishing_house;
  const { run, package_sha256: digest } = reviewed;
  const prior = registry.lookup(run, digest);
  if (prior?.entry_id) {
    const existing = await cms("/v1/entries/" + prior.entry_id);
    if (existing.status === 404) throw new FactoryError(409, "The linked CMS entry is unavailable. This run cannot create a second draft.");
    if (existing.status !== 200) throw new FactoryError(503, "CMS could not verify the linked handoff entry.");
    const row = asDraft(existing.data?.data, reviewed);
    if (row.id !== prior.entry_id) throw new FactoryError(503, "CMS did not return the linked entry.");
    return { id: row.id, status: "draft", reused: true };
  }
  const existing = await findLegacy(cms, draft);
  if (existing) {
    registry.link(run, digest, existing.id);
    return { id: existing.id, status: "draft", reused: true };
  }
  if (prior || !registry.reserve(run, digest)) {
    throw new FactoryError(409, "A handoff was already attempted. An operator must reconcile it before retrying.");
  }
  const created = await cms("/v1/entries", draft, digest);
  const row = created.data?.data;
  if (created.status !== 201) {
    if ([400, 401, 403, 404, 415, 422, 429].includes(created.status)) registry.release(run, digest);
    throw new FactoryError(created.status >= 400 && created.status < 500 ? created.status : 503, "CMS did not admit the draft.");
  }
  const accepted = asDraft(row, reviewed);
  registry.link(run, digest, accepted.id);
  return { id: accepted.id, status: "draft", reused: false };
}
