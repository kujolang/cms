import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class CommunityError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (condition, status, message) => { if (!condition) throw new CommunityError(status, message); };
const key = (value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/u.test(value);
export const permits = (actor, permission) => actor.permissions?.some((value) => value === "*" || value === permission ||
  (typeof value === "string" && value.endsWith(".*") && permission.startsWith(value.slice(0, -1))));
const reasons = ["spam", "harassment", "unsafe", "off_topic", "other"];

function text(value, maximum, name, optional = false) {
  check(typeof value === "string" && value.length <= maximum && (optional || value.trim().length > 0) &&
    !/\u0000/u.test(value), 400, "Invalid " + name + ".");
  return value.trim();
}

function offset(value) {
  check(Number.isSafeInteger(value) && value >= 0 && value <= 100_000, 400, "Invalid page offset.");
  return value;
}

function privateFile(path) {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error("Community needs a private mode-0600 database file.");
}

const searchKey = value => value.normalize("NFC").toLowerCase().normalize("NFC");

export function openCommunity({ path, now = Date.now }) {
  privateFile(path);
  const db = new DatabaseSync(path);
  db.function("search_key", { deterministic: true }, searchKey);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS groups (key TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL,
      tiers TEXT NOT NULL,enabled INTEGER NOT NULL,version INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY,group_key TEXT NOT NULL REFERENCES groups(key),title TEXT NOT NULL,
      author_name TEXT NOT NULL,author_id INTEGER NOT NULL,locked INTEGER NOT NULL,hidden INTEGER NOT NULL,
      version INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS group_threads ON threads(group_key,updated_at DESC);
    CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY,thread_id TEXT NOT NULL REFERENCES threads(id),
      author_name TEXT NOT NULL,author_id INTEGER NOT NULL,body TEXT NOT NULL,hidden INTEGER NOT NULL,
      version INTEGER NOT NULL,created_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS thread_posts ON posts(thread_id,created_at);
    CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY,post_id TEXT NOT NULL REFERENCES posts(id),reporter INTEGER NOT NULL,
      reason TEXT NOT NULL,state TEXT NOT NULL,version INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(post_id,reporter)) STRICT;
    CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT,actor INTEGER NOT NULL,action TEXT NOT NULL,
      resource TEXT NOT NULL,created_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS member_profiles (subject INTEGER PRIMARY KEY, name TEXT NOT NULL, bio TEXT NOT NULL,
      share INTEGER NOT NULL CHECK(share IN (0,1)), version INTEGER NOT NULL) STRICT;
  `);
  const group = db.prepare("SELECT * FROM groups WHERE key=?");
  const thread = db.prepare("SELECT * FROM threads WHERE id=?");
  const post = db.prepare("SELECT * FROM posts WHERE id=?");
  const report = db.prepare("SELECT * FROM reports WHERE id=?");
  const audit = db.prepare("INSERT INTO audit(actor,action,resource,created_at) VALUES(?,?,?,?)");
  const readProfile = db.prepare("SELECT name,bio,share,version FROM member_profiles WHERE subject=?");
  const saveProfile = db.prepare(`INSERT INTO member_profiles(subject,name,bio,share,version) VALUES(?,?,?,?,1)
    ON CONFLICT(subject) DO UPDATE SET name=excluded.name,bio=excluded.bio,share=excluded.share,version=member_profiles.version+1
    RETURNING name,bio,share,version`);
  const log = (actor, action, resource) => audit.run(actor.id, action, resource, now());
  const publicGroup = (row) => ({ key: row.key, name: row.name, description: row.description });
  const publicThread = (row) => ({ id: row.id, group: row.group_key, title: row.title, author: row.author_name,
    locked: row.locked === 1, created_at: row.created_at, updated_at: row.updated_at });
  const publicPost = (row) => ({ id: row.id, author: row.author_name, body: row.body, created_at: row.created_at,
    ...(row.profile_name && { profile: { name: row.profile_name, bio: row.profile_bio } }) });
  const profile = (row) => ({ name: row.name, bio: row.bio, shared: row.share === 1, version: row.version });
  const displayName = (actor) => String(actor.display_name || actor.username || "Community member").slice(0, 120);
  const addPost = db.prepare("INSERT INTO posts VALUES(?,?,?,?,?,0,1,?) RETURNING *");
  const isManager = (actor) => permits(actor, "community.manage");
  function moderator(actor) {
    check(isManager(actor) || permits(actor, "community.moderate"), 403, "Community moderator permission is required.");
  }
  function tx(operation, write = true) {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function eligible(row, tiers) {
    if (!row?.enabled || !tiers.length) return false;
    const required = JSON.parse(row.tiers);
    return required.length === 0 || required.some((tier) => tiers.includes(tier));
  }
  function visibleGroup(groupKey, tiers) {
    const row = group.get(groupKey);
    check(eligible(row, tiers), 404, "Discussion group was not found.");
    return row;
  }
  function visibleThread(threadId, tiers) {
    const row = thread.get(threadId);
    check(row && !row.hidden, 404, "Discussion was not found.");
    visibleGroup(row.group_key, tiers);
    return row;
  }

  return {
    profile(actor) {
      const row = readProfile.get(actor.id);
      return row ? profile(row) : { name: "", bio: "", shared: false, version: 0 };
    },
    saveProfile(actor, input) {
      check(typeof input.shared === "boolean", 400, "Choose whether to share your member profile.");
      const name = text(input.name, 120, "profile name", !input.shared);
      const bio = text(input.bio, 600, "profile biography", true);
      return tx(() => {
        const previous = readProfile.get(actor.id);
        check((previous?.version ?? 0) === input.expected_version, 409, "Member profile changed.");
        const saved = saveProfile.get(actor.id, name, bio, Number(input.shared));
        log(actor, "profile.saved", String(actor.id));
        return profile(saved);
      });
    },
    setGroup(actor, input) {
      check(isManager(actor), 403, "Community manager permission is required.");
      check(key(input.key) && typeof input.enabled === "boolean" && Array.isArray(input.tiers) &&
        input.tiers.length <= 30 && new Set(input.tiers).size === input.tiers.length &&
        input.tiers.every(key), 400, "Invalid group or membership tiers.");
      const name = text(input.name, 120, "group name");
      const description = text(input.description ?? "", 500, "group description", true);
      return tx(() => {
        const current = group.get(input.key);
        check((current?.version ?? 0) === input.expected_version, 409, "Discussion group changed.");
        check(current || db.prepare("SELECT count(*) AS n FROM groups").get().n < 100, 409, "Discussion group limit reached.");
        const saved = db.prepare(`INSERT INTO groups VALUES(?,?,?,?,?,1) ON CONFLICT(key) DO UPDATE SET name=excluded.name,
          description=excluded.description,tiers=excluded.tiers,enabled=excluded.enabled,version=version+1 RETURNING *`)
          .get(input.key, name, description, JSON.stringify([...input.tiers].sort()), Number(input.enabled));
        log(actor, "group.saved", input.key);
        return { key: saved.key, version: saved.version };
      });
    },

    managedGroups(actor) {
      check(isManager(actor), 403, "Community manager permission is required.");
      return db.prepare("SELECT * FROM groups ORDER BY key").all().map((row) =>
        ({ ...row, enabled: row.enabled === 1, tiers: JSON.parse(row.tiers) }));
    },
    groups(tiers) {
      return db.prepare("SELECT * FROM groups WHERE enabled=1 ORDER BY key").all().filter((row) => eligible(row, tiers)).map(publicGroup);
    },
    threads(groupKey,tiers,skip,search="") { return this.threadPage(groupKey,tiers,skip,{search}).threads; },
    threadPage(groupKey,tiers,skip,{ search="", state="", order="activity", limit=50, counts=false }={}) {
      return tx(() => {
        visibleGroup(groupKey,tiers);
        const title = searchKey(text(search,120,"discussion search",true));
        check(["","open","locked"].includes(state) && ["activity","created"].includes(order) && Number.isSafeInteger(limit) &&
          limit>=1 && limit<=50 && typeof counts==="boolean",400,"Invalid discussion filters.");
        const orderBy = order==="created" ? "created_at" : "updated_at";
        const page = offset(skip);
        const rows = db.prepare(`SELECT * FROM threads WHERE group_key=? AND hidden=0 AND (?='' OR instr(search_key(title),?)>0)
          AND (?='' OR locked=?) ORDER BY ${orderBy} DESC,id LIMIT ? OFFSET ?`).all(groupKey,title,title,state,Number(state==="locked"),limit+1,page);
        const posts = counts ? db.prepare("SELECT COUNT(*) AS count FROM posts WHERE thread_id=? AND hidden=0") : null;
        return { threads:rows.slice(0,limit).map(row=>({...publicThread(row),...(posts && { visible_posts:posts.get(row.id).count })})),
          next_offset:rows.length>limit && page+limit<=100_000 ? page+limit : null,
          ...(rows.length > limit && page + limit > 100_000 && { truncated: true }) };
      },false);
    },
    create(actor, tiers, groupKey, input) {
      const title = text(input.title, 180, "discussion title");
      const body = text(input.body, 12000, "discussion text");
      return tx(() => {
        visibleGroup(groupKey, tiers);
        const id = randomUUID();
        const time = now();
        const inserted = db.prepare("INSERT INTO threads VALUES(?,?,?,?,?,0,0,1,?,?) RETURNING *")
          .get(id, groupKey, title, displayName(actor), actor.id, time, time);
        addPost.get(randomUUID(), id, displayName(actor), actor.id, body, time);
        return publicThread(inserted);
      });
    },
    read(id, tiers, skip) {
      return tx(() => {
        const row = visibleThread(id, tiers);
      const posts = db.prepare(`SELECT p.*, profile.name AS profile_name, profile.bio AS profile_bio
        FROM posts p LEFT JOIN member_profiles profile ON profile.subject=p.author_id AND profile.share=1
        WHERE p.thread_id=? AND p.hidden=0 ORDER BY p.created_at,p.rowid LIMIT 50 OFFSET ?`)
          .all(id, offset(skip)).map(publicPost);
        return { thread: publicThread(row), posts };
      }, false);
    },
    reply(actor, tiers, id, input) {
      const body = text(input.body, 12000, "reply");
      return tx(() => {
        const discussion = visibleThread(id, tiers);
        check(!discussion.locked, 409, "This discussion is locked.");
        const time = now();
        const item = addPost.get(randomUUID(), id, displayName(actor), actor.id, body, time);
        db.prepare("UPDATE threads SET updated_at=? WHERE id=?").run(time, id);
        return publicPost(item);
      });
    },
    submitReport(actor, tiers, threadId, input) {
      check(typeof input.post_id === "string" && reasons.includes(input.reason), 400, "Choose a supported report reason.");
      return tx(() => {
        visibleThread(threadId, tiers);
        const item = post.get(input.post_id);
        check(item?.thread_id === threadId && !item.hidden, 404, "Post was not found.");
        const existing = db.prepare("SELECT id FROM reports WHERE post_id=? AND reporter=?").get(item.id, actor.id);
        if (existing) return { id: existing.id, reused: true };
        const id = randomUUID();
        db.prepare("INSERT INTO reports VALUES(?,?,?,?,'open',1,?)").run(id, item.id, actor.id, input.reason, now());
        log(actor, "report.opened", id);
        return { id, reused: false };
      });
    },
    moderatorQueue(actor, skip, {group="",reason="",state=""}={}) {
      moderator(actor);
      check((group===""||key(group)) && (reason===""||reasons.includes(reason)) &&
        ["","open","resolved","dismissed"].includes(state),400,"Invalid report filters.");
      return db.prepare(`SELECT r.*,p.thread_id,p.body,p.hidden AS post_hidden,p.version AS post_version,t.version AS thread_version
        FROM reports r JOIN posts p ON p.id=r.post_id JOIN threads t ON p.thread_id=t.id
        WHERE (?='' OR t.group_key=?) AND (?='' OR r.reason=?) AND (?='' OR r.state=?)
        ORDER BY r.created_at DESC,r.id LIMIT 50 OFFSET ?`).all(group,group,reason,reason,state,state,offset(skip));
    },
    moderate(actor, item, id, input) {
      moderator(actor);
      return tx(() => {
        const row = (item === "thread" ? thread : item === "post" ? post : report).get(id);
        check(row, 404, "Moderation target was not found.");
        check(row.version === input.expected_version, 409, "Moderation target changed.");
        if (item === "thread") {
          const supported = { hide: ["hidden", 1], restore: ["hidden", 0], lock: ["locked", 1], unlock: ["locked", 0] };
          check(Object.hasOwn(supported, input.action), 400, "Unknown thread moderation action.");
          const [column, value] = supported[input.action];
          db.prepare("UPDATE threads SET " + column + "=?,version=version+1 WHERE id=?").run(value, id);
        } else if (item === "post") {
          check(["hide", "restore"].includes(input.action), 400, "Unknown post moderation action.");
          db.prepare("UPDATE posts SET hidden=?,version=version+1 WHERE id=?").run(Number(input.action === "hide"), id);
        } else {
          check(["resolve", "dismiss"].includes(input.action), 400, "Unknown report disposition.");
          check(row.state === "open", 409, "Report was already closed.");
          db.prepare("UPDATE reports SET state=?,version=version+1 WHERE id=?").run(input.action === "resolve" ? "resolved" : "dismissed", id);
        }
        log(actor, item + "." + input.action, id);
        return { id, version: row.version + 1 };
      });
    },
    audit(actor, skip) {
      moderator(actor);
      return db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100 OFFSET ?").all(offset(skip));
    },
    stats() {
      return { discussion_threads: db.prepare("SELECT count(*) AS n FROM threads WHERE hidden=0").get().n,
        open_reports: db.prepare("SELECT count(*) AS n FROM reports WHERE state='open'").get().n };
    },
    close() { db.close(); },
  };
}
