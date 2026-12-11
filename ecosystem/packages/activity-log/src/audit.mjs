import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export class ActivityError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const symbol = /^[A-Za-z][A-Za-z0-9_.:-]{0,95}$/u;
const target = /^(?:[0-9]{1,18}|[a-zA-Z][a-zA-Z0-9_-]{1,63})$/u;
const methods = ["GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"];
const filters = ["limit","before","after","through","action","actor","target_type","target_id","status","method"];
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
      if ([...params.keys()].some(name=>!filters.includes(name)) || new Set(params.keys()).size !== params.size ||
          (params.has("after") && params.has("before"))) throw new ActivityError(400,"Ambiguous activity filters or cursor");
      const limit = integer(params.get("limit") ?? "30", 1, maximum);
      const conditions = [];
      const bindings = [];
      const forward = params.has("after") ? integer(params.get("after"),0,Number.MAX_SAFE_INTEGER) : null;
      if (forward !== null) {
        conditions.push("id>?");
        bindings.push(forward);
      }
      if (params.has("before")) {
        conditions.push("id<?");
        bindings.push(integer(params.get("before"), 1, Number.MAX_SAFE_INTEGER));
      }
      if (params.has("through")) {
        conditions.push("id<=?");
        bindings.push(integer(params.get("through"),1,Number.MAX_SAFE_INTEGER));
      }
      for (const name of ["action", "actor", "target_type"]) {
        if (params.has(name)) {
          conditions.push(name + "=?");
          bindings.push(key(params.get(name), name));
        }
      }
      if (params.has("target_id")) {
        const value = params.get("target_id");
        if (!target.test(value)) throw new ActivityError(400,"Invalid activity target ID");
        conditions.push("target_id=?");
        bindings.push(value);
      }
      if (params.has("method")) {
        const method = params.get("method");
        if (!methods.includes(method)) throw new ActivityError(400,"Invalid activity HTTP method");
        conditions.push("method=?");
        bindings.push(method);
      }
      if (params.has("status")) {
        const value = params.get("status");
        if (/^[1-5]xx$/u.test(value)) {
          const first = Number(value[0]) * 100;
          conditions.push("status_code BETWEEN ? AND ?");
          bindings.push(first, first + 99);
        } else {
          conditions.push("status_code=?");
          bindings.push(integer(value, 100, 599));
        }
      }
      const query = "SELECT id,created_at,action,status_code,actor,target_type,target_id,method FROM audit_log" +
        (conditions.length ? " WHERE " + conditions.join(" AND ") : "") + (forward === null ? " ORDER BY id DESC LIMIT ?" : " ORDER BY id ASC LIMIT ?");
      const rows = db.prepare(query).all(...bindings, limit + 1);
      const records = rows.slice(0, limit).map(row => ({
        id: row.id, time: row.created_at, action: symbol.test(row.action) ? row.action : "other",
        status: row.status_code, actor: actorName(String(row.actor)),
        target_type: symbol.test(row.target_type) ? row.target_type : null,
        target_id: target.test(row.target_id) ? row.target_id : null,
        method: methods.includes(row.method) ? row.method : null,
      }));
      if (forward !== null) return { records, checkpoint:records.at(-1)?.id??forward, has_more:rows.length>limit };
      return { records, next_before: rows.length > limit ? records.at(-1).id : null };
    },
  };
}

export function summarizePage(page) {
  const statuses = {"1xx":0,"2xx":0,"3xx":0,"4xx":0,"5xx":0,other:0};
  const actions = new Map();
  for (const record of page.records) {
    const group = Math.floor(record.status/100) + "xx";
    statuses[Object.hasOwn(statuses,group) ? group : "other"]++;
    actions.set(record.action,(actions.get(record.action) ?? 0)+1);
  }
  return { sampled:page.records.length, truncated:page.has_more ?? (page.next_before !== null), status_counts:statuses,
    actions:[...actions].map(([action,count])=>({action,count})).sort((left,right)=>right.count-left.count || left.action.localeCompare(right.action,"en")) };
}

const escape = value => String(value ?? "").replace(/[&<>"']/gu, symbol =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[symbol]);
export function activityPage(page, original) {
  const rows = page.records.map(row => "<tr>" + [row.time, row.action, row.actor, row.target_type, row.target_id, row.status]
    .map(value => "<td>" + escape(value) + "</td>").join("") + "</tr>").join("");
  const next = new URLSearchParams(original);
  let label = "";
  if (page.has_more) {
    next.set("after", page.checkpoint);
    label = "Newer activity";
  } else if (page.next_before) {
    next.set("before", page.next_before);
    label = "Older activity";
  }
  const link = label ? '<p><a href="/activity?' + escape(next.toString()) + '">' + label + '</a></p>' : "";
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    "<title>CMS Activity</title><main><h1>CMS Activity</h1><form method=GET>" +
    [["action", "Action"], ["actor", "Actor"], ["target_type", "Target type"], ["target_id", "Target ID"], ["method", "HTTP method"], ["status", "HTTP status or class"]].map(([name, label]) =>
      '<label>' + label + ' <input name="' + name + '" value="' + escape(original.get(name)) + '"></label> ').join("") +
    '<button>Filter</button></form><table><caption>CMS audit events</caption><thead><tr>' +
    "<th>Time</th><th>Action</th><th>Actor</th><th>Target type</th><th>Target ID</th><th>Status</th></tr></thead><tbody>" +
    (rows || '<tr><td colspan="6">No matching activity.</td></tr>') + "</tbody></table>" + link + "</main></html>";
}
