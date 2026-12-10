import { DatabaseSync } from "node:sqlite";

export function createJournal(database) {
  const db = new DatabaseSync(database);
  db.exec("PRAGMA busy_timeout=3000");
  db.exec([
    "CREATE TABLE IF NOT EXISTS portal_posts (",
    "id INTEGER PRIMARY KEY, account TEXT NOT NULL, project TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('update','message')),",
    "actor INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('client','staff')), request_id TEXT NOT NULL,",
    "title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,",
    "UNIQUE(account,project,kind,actor,request_id)) STRICT;",
    "CREATE INDEX IF NOT EXISTS portal_post_list ON portal_posts(account,project,kind,id DESC);",
    "CREATE INDEX IF NOT EXISTS portal_activity ON portal_posts(account,project,id DESC);",
  ].join(" "));
  const poll = db.prepare("SELECT id,role,title,body,created_at FROM portal_posts WHERE account=? AND project=? AND kind=? AND id<? ORDER BY id DESC LIMIT 26");
  const activity = db.prepare("SELECT id,kind,role,title,body,created_at FROM portal_posts WHERE account=? AND project=? AND id<? ORDER BY id DESC LIMIT 26");
  const add = db.prepare("INSERT INTO portal_posts(account,project,kind,actor,role,request_id,title,body,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,project,kind,actor,request_id) DO NOTHING");
  const exact = db.prepare("SELECT id,role,title,body,created_at FROM portal_posts WHERE account=? AND project=? AND kind=? AND actor=? AND request_id=?");
  return {
    list(project, kind, cursor) {
      const rows = poll.all(project.account.id, project.id, kind, cursor);
      return { items: rows.slice(0, 25), next_before: rows.length > 25 ? rows[24].id : null };
    },
    activity(project, cursor) {
      const rows = activity.all(project.account.id, project.id, cursor);
      return { items: rows.slice(0, 25), next_before: rows.length > 25 ? rows[24].id : null };
    },
    put(project, kind, actor, role, input, now) {
      const key = [project.account.id, project.id, kind, actor, input.request_id];
      const write = add.run(...key.slice(0,4), role, key[4], input.title, input.body, now);
      const result = exact.get(...key);
      return { created: write.changes === 1, conflict: result.title !== input.title || result.body !== input.body, result };
    },
    close() { db.close(); },
  };
}
