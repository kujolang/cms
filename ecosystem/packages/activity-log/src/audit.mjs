import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export class ActivityError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const symbol = /^[A-Za-z][A-Za-z0-9_.:-]{0,95}$/u;
const target = /^(?:[0-9]{1,18}|[a-zA-Z][a-zA-Z0-9_-]{1,63})$/u;
function key(value, name) {
  if (typeof value !== "string" || !symbol.test(value)) throw new ActivityError(400, "Invalid " + name);
  return value;
}
function integer(value, min, max) {
  if (!/^\d{1,16}$/u.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new ActivityError(400, "Invalid activity cursor or limit");
  }
  return Number(value);
}
function actorName(value) {
  if (value === "anonymous" || /^token:[a-f0-9]{12}$/u.test(value) ||
      /^(session|user):[A-Za-z0-9_-]{1,70}$/u.test(value)) return value;
  return "actor:" + createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export function openAudit(path) {
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid()) throw new Error("Use the owned CMS SQLite database");
  const db = new DatabaseSync(path, { readOnly: true, timeout: 3000 });
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
  db.prepare("SELECT id,actor,action FROM audit_log LIMIT 1").get();
  return {
    close: () => db.close(),
    list(params, maximum = 100) {
      const limit = integer(params.get("limit") ?? "30", 1, maximum);
      const conditions = [];
      const bindings = [];
      if (params.has("before")) {
        conditions.push("id<?");
        bindings.push(integer(params.get("before"), 1, Number.MAX_SAFE_INTEGER));
      }
      for (const name of ["action", "actor", "target_type"]) {
        if (params.has(name)) {
          conditions.push(name + "=?");
          bindings.push(key(params.get(name), name));
        }
      }
      if (params.has("status")) {
        const value = params.get("status");
        if (params.getAll("status").length > 1) throw new ActivityError(400, "Invalid activity status filter");
        if (/^[1-5]xx$/u.test(value)) {
          const first = Number(value[0]) * 100;
          conditions.push("status_code BETWEEN ? AND ?");
          bindings.push(first, first + 99);
        } else {
          conditions.push("status_code=?");
          bindings.push(integer(value, 100, 599));
        }
      }
      const query = "SELECT id,created_at,action,status_code,actor,target_type,target_id FROM audit_log" +
        (conditions.length ? " WHERE " + conditions.join(" AND ") : "") + " ORDER BY id DESC LIMIT ?";
      const rows = db.prepare(query).all(...bindings, limit + 1);
      const records = rows.slice(0, limit).map(row => ({
        id: row.id, time: row.created_at, action: symbol.test(row.action) ? row.action : "other",
        status: row.status_code, actor: actorName(String(row.actor)),
        target_type: symbol.test(row.target_type) ? row.target_type : null,
        target_id: target.test(row.target_id) ? row.target_id : null,
      }));
      return { records, next_before: rows.length > limit ? records.at(-1).id : null };
    },
  };
}

const escape = value => String(value ?? "").replace(/[&<>"']/gu, symbol =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[symbol]);
export function activityPage(page, original) {
  const rows = page.records.map(row => "<tr>" + [row.time, row.action, row.actor, row.target_type, row.target_id, row.status]
    .map(value => "<td>" + escape(value) + "</td>").join("") + "</tr>").join("");
  const next = new URLSearchParams(original);
  if (page.next_before) next.set("before", page.next_before);
  const link = page.next_before ? '<p><a href="/activity?' + escape(next.toString()) + '">Older activity</a></p>' : "";
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    "<title>CMS Activity</title><main><h1>CMS Activity</h1><form method=GET>" +
    [["action", "Action"], ["actor", "Actor"], ["target_type", "Target type"], ["status", "HTTP status or class"]].map(([name, label]) =>
      '<label>' + label + ' <input name="' + name + '" value="' + escape(original.get(name)) + '"></label> ').join("") +
    '<button>Filter</button></form><table><caption>CMS audit events</caption><thead><tr>' +
    "<th>Time</th><th>Action</th><th>Actor</th><th>Target type</th><th>Target ID</th><th>Status</th></tr></thead><tbody>" +
    (rows || '<tr><td colspan="6">No matching activity.</td></tr>') + "</tbody></table>" + link + "</main></html>";
}
