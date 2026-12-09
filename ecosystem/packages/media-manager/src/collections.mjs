import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check, permits, positive } from "./media.mjs";

export function canRead(actor) { return permits(actor, "media.read") || canEdit(actor); }
export function canEdit(actor) { return permits(actor, "media.manage") || permits(actor, "cms.write"); }

function privateFile(path) {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error("Media Manager needs a private mode-0600 database file.");
}

export function openCollections({ path, now = Date.now }) {
  privateFile(path);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS collections (key TEXT PRIMARY KEY, name TEXT NOT NULL, owner INTEGER NOT NULL,
      version INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS items (collection TEXT NOT NULL REFERENCES collections(key), media_id INTEGER NOT NULL,
      position INTEGER NOT NULL, PRIMARY KEY(collection,media_id)) STRICT;
  `);
  const fetchCollection = db.prepare("SELECT * FROM collections WHERE key=?");
  const insertItem = db.prepare("INSERT INTO items VALUES(?,?,?)");
  const itemIds = db.prepare("SELECT media_id FROM items WHERE collection=? ORDER BY position");
  const administer = (actor) => permits(actor, "admin.settings");
  function eligible(actor, row) { return row && (row.owner === actor.id || administer(actor)); }
  function visible(actor, row) {
    check(eligible(actor, row), 404, "Collection was not found.");
    return { key: row.key, name: row.name, version: row.version, updated_at: row.updated_at,
      media_ids: itemIds.all(row.key).map((item) => item.media_id) };
  }
  return {
    list(actor, offset = 0) {
      check(canRead(actor), 403, "Media read permission is required.");
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 100_000, 400, "Invalid page offset.");
      return db.prepare("SELECT * FROM collections WHERE owner=? OR ? ORDER BY key LIMIT 100 OFFSET ?")
        .all(actor.id, Number(administer(actor)), offset).map((row) => visible(actor, row));
    },
    set(actor, input) {
      check(canEdit(actor), 403, "Media manager permission is required.");
      check(typeof input.key === "string" && /^[a-z][a-z0-9_-]{0,63}$/u.test(input.key) &&
        typeof input.name === "string" && input.name.trim().length > 0 && input.name.length <= 160 &&
        !/[\u0000-\u001f]/u.test(input.name) && Array.isArray(input.media_ids) && input.media_ids.length <= 50 &&
        input.media_ids.every(positive) && new Set(input.media_ids).size === input.media_ids.length, 400,
      "Use a collection key, name and distinct CMS media IDs.");
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = fetchCollection.get(input.key);
        if (current) check(eligible(actor, current), 404, "Collection was not found.");
        check((current?.version ?? 0) === input.expected_version, 409, "Collection changed.");
        const saved = db.prepare(`INSERT INTO collections VALUES(?,?,?,1,?) ON CONFLICT(key) DO UPDATE SET
          name=excluded.name,version=version+1,updated_at=excluded.updated_at RETURNING *`)
          .get(input.key, input.name.trim(), actor.id, now());
        db.prepare("DELETE FROM items WHERE collection=?").run(input.key);
        input.media_ids.forEach((id, index) => insertItem.run(input.key, id, index));
        const result = visible(actor, saved);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    stats() { return { collections: db.prepare("SELECT count(*) AS total FROM collections").get().total }; },
    close() { db.close(); },
  };
}
