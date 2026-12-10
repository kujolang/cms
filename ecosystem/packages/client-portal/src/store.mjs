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
  const activityScope = "WHERE account=? AND project=? AND (? IS NULL OR kind=?) AND (? IS NULL OR role=?)";
  const activity = db.prepare(`SELECT id,kind,role,title,body,created_at FROM portal_posts ${activityScope} AND id<? ORDER BY id DESC LIMIT ?`);
  const after = db.prepare(`SELECT id,kind,role,title,body,created_at FROM portal_posts ${activityScope} AND id>? ORDER BY id ASC LIMIT ?`);
  const counts = db.prepare("SELECT kind, COUNT(*) AS posts, MAX(id) AS newest_id FROM portal_posts WHERE account=? AND project=? GROUP BY kind");
  const add = db.prepare("INSERT INTO portal_posts(account,project,kind,actor,role,request_id,title,body,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,project,kind,actor,request_id) DO NOTHING");
  const exact = db.prepare("SELECT id,role,title,body,created_at FROM portal_posts WHERE account=? AND project=? AND kind=? AND actor=? AND request_id=?");
  return {
    list(project, kind, cursor) {
      const rows = poll.all(project.account.id, project.id, kind, cursor);
      return { items: rows.slice(0, 25), next_before: rows.length > 25 ? rows[24].id : null };
    },
    activity(project, { before, after: forward, kind, role, limit }) {
      const args = [project.account.id, project.id, kind, kind, role, role];
      if (forward !== null) {
        const rows = after.all(...args, forward, limit + 1);
        const items = rows.slice(0, limit);
        return { items, checkpoint: items.at(-1)?.id ?? forward, has_more: rows.length > limit };
      }
      const rows = activity.all(...args, before, limit + 1);
      return { items: rows.slice(0, limit), next_before: rows.length > limit ? rows[limit - 1].id : null };
    },
    activitySummary(project) {
      const rows = counts.all(project.account.id, project.id);
      const totals = { update: 0, message: 0 };
      for (const row of rows) totals[row.kind] = row.posts;
      return { counts: totals, newest_id: rows.length ? Math.max(...rows.map(row => row.newest_id)) : 0 };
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
