import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class CommentError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const identifier = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export const hasPermission = (actor, rule) => actor.permissions?.some(permission =>
  typeof permission === "string" && (permission === "*" || permission === rule ||
    (permission.endsWith(".*") && rule.startsWith(permission.slice(0, -1)))));

export function openComments(path, now = Date.now) {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(path, "ax", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const file = lstatSync(path);
    if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077)) throw new Error("Use an owned private comments database");
  }
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS comments(
      id TEXT PRIMARY KEY, entry_id INTEGER NOT NULL, parent TEXT REFERENCES comments(id),
      depth INTEGER NOT NULL CHECK(depth BETWEEN 0 AND 4), actor INTEGER NOT NULL,
      author TEXT NOT NULL, posted INTEGER NOT NULL, body TEXT NOT NULL, request_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','approved','hidden')), version INTEGER NOT NULL,
      UNIQUE(actor,request_id)
    );
    CREATE INDEX IF NOT EXISTS comment_thread ON comments(entry_id,parent,state,posted);
    CREATE INDEX IF NOT EXISTS comment_recent ON comments(actor,posted);
    CREATE INDEX IF NOT EXISTS comment_queue ON comments(state,posted,id);
    CREATE TABLE IF NOT EXISTS comment_decisions(
      comment TEXT REFERENCES comments(id), version INTEGER, actor INTEGER, decided INTEGER, state TEXT,
      PRIMARY KEY(comment,version)
    ) WITHOUT ROWID;
  `);
  const find = db.prepare("SELECT * FROM comments WHERE id=?");
  const retry = db.prepare("SELECT * FROM comments WHERE actor=? AND request_id=?");
  const recent = db.prepare("SELECT count(*) AS count FROM comments WHERE actor=? AND posted>=?");
  const add = db.prepare("INSERT INTO comments VALUES(?,?,?,?,?,?,?,?,?,'pending',1)");
  const update = db.prepare("UPDATE comments SET state=?,version=version+1 WHERE id=? AND version=?");
  const audit = db.prepare("INSERT INTO comment_decisions VALUES(?,?,?,?,?)");
  const window = "AND (? IS NULL OR entry_id=?) AND (? IS NULL OR posted<?)";
  const queue = db.prepare(`SELECT id,entry_id,parent,author,posted,body,state,version FROM comments WHERE state=? ${window}
    ORDER BY posted,id LIMIT ? OFFSET ?`);
  const queueCounts = db.prepare("SELECT state,COUNT(*) AS count FROM comments WHERE 1=1 " + window + " GROUP BY state ORDER BY state");
  const visible = db.prepare(`
    WITH RECURSIVE public_thread(id,parent,author,posted,body,depth) AS (
      SELECT id,parent,author,posted,body,depth FROM comments
        WHERE entry_id=? AND parent IS NULL AND state='approved'
      UNION ALL
      SELECT c.id,c.parent,c.author,c.posted,c.body,c.depth FROM comments c JOIN public_thread p ON c.parent=p.id
        WHERE c.entry_id=? AND c.state='approved'
      ORDER BY 4,1 LIMIT 201
    ) SELECT * FROM public_thread ORDER BY posted,id
  `);
  const approvedParent = db.prepare(`
    WITH RECURSIVE ancestry(id,parent,depth) AS (
      SELECT id,parent,depth FROM comments WHERE id=? AND entry_id=? AND state='approved'
      UNION ALL
      SELECT c.id,c.parent,c.depth FROM comments c JOIN ancestry child ON child.parent=c.id
        WHERE c.entry_id=? AND c.state='approved' AND c.depth=child.depth-1
    )
    SELECT depth FROM ancestry WHERE id=? AND EXISTS(SELECT 1 FROM ancestry WHERE parent IS NULL AND depth=0)
  `);
  function atomic(apply) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = apply(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function publicPage(entryId) {
    const rows = visible.all(entryId, entryId);
    return { comments: rows.slice(0, 200), truncated: rows.length > 200 };
  }
  return {
    close: () => db.close(),
    publicComments(entryId) { return publicPage(entryId).comments; },
    publicPage,
    queue(state,offset) { return this.moderationPage(state,offset).comments; },
    moderationPage(state,offset,{ entry=null,before=null,limit=50,summary=false,ancestry=false }={}) {
      const positive = value => Number.isSafeInteger(value) && value>0;
      if (!["pending","approved","hidden"].includes(state) || !Number.isSafeInteger(offset) || offset<0 || offset>9999 ||
          (entry!==null && !positive(entry)) || (before!==null && !positive(before)) || !positive(limit) || limit>50 ||
          typeof summary!=="boolean" || typeof ancestry!=="boolean") throw new CommentError(400,"Invalid moderation filter");
      const bindings=[entry,entry,before,before];
      const rows=queue.all(state,...bindings,limit+1,offset);
      const comments=rows.slice(0,limit).map(row=>ancestry?{...row,
        approval_visible:!row.parent || Boolean(approvedParent.get(row.parent,row.entry_id,row.entry_id,row.parent)),
      }:row);
      const next = rows.length > limit ? offset + limit : null;
      return { comments, next_offset: next !== null && next <= 9999 ? next : null,
        ...(next !== null && next > 9999 && { truncated: true }),
        ...(summary && {states:Object.fromEntries(queueCounts.all(...bindings).map(row=>[row.state,row.count]))})};
    },
    submit(entry, actor, { request_id, parent = null, body }) {
      return atomic(() => {
        const existing = retry.get(actor.id, request_id);
        if (existing) {
          if (existing.entry_id !== entry || existing.parent !== parent || existing.body !== body) throw new CommentError(409, "Conflicting request ID");
          return { id: existing.id, state: existing.state, reused: true };
        }
        const posted = now();
        if (recent.get(actor.id, posted - 1_800_000).count >= 5) throw new CommentError(429, "Please wait before commenting again");
        const ancestor = parent ? approvedParent.get(parent, entry, entry, parent) : null;
        if (parent && !ancestor) throw new CommentError(404, "Parent comment is unavailable");
        const depth = ancestor ? ancestor.depth + 1 : 0;
        if (depth > 4) throw new CommentError(409, "This thread has reached its maximum depth");
        const id = randomUUID();
        const alias = String(actor.display_name || actor.username || "Reader").trim().slice(0, 100) || "Reader";
        add.run(id, entry, parent, depth, actor.id, alias, posted, body, request_id);
        return { id, state: "pending", reused: false };
      });
    },
    decide(id, state, version, actor) {
      return atomic(() => {
        const existing = find.get(id);
        if (!existing) throw new CommentError(404, "Comment is unavailable");
        if (!update.run(state, id, version).changes) throw new CommentError(409, "Comment changed; reopen the moderation item");
        audit.run(id, version + 1, actor, now(), state);
        return { id, state, version: version + 1 };
      });
    },
  };
}

const escape = text => String(text).replace(/[&<>"']/gu, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
export function commentsSection(rows, { truncated = false } = {}) {
  const children = Map.groupBy(rows, row => row.parent);
  function list(parent) {
    const items = children.get(parent) ?? [];
    return items.length ? "<ol>" + items.map(item =>
      "<li><p><strong>" + escape(item.author) + "</strong></p><p>" + escape(item.body) + "</p>" +
      list(item.id) + "</li>").join("") + "</ol>" : "";
  }
  return '<section aria-labelledby="cms-comments"><h2 id="cms-comments">Comments</h2>' +
    (list(null) || "<p>No approved comments yet.</p>") +
    (truncated ? "<p>Showing the first 200 approved comments and replies.</p>" : "") + "</section>";
}
