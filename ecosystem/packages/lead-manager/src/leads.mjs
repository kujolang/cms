import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseIsoInstant } from "./iso-instant.mjs";

export class LeadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const allowed = (actor, permission) => actor.permissions?.some((rule) =>
  rule === "*" || rule === permission || (typeof rule === "string" && rule.endsWith(".*") && permission.startsWith(rule.slice(0, -1))));
const require = (condition, status, message) => { if (!condition) throw new LeadError(status, message); };
const key = /^[a-z][a-z0-9_-]{0,63}$/u;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;
const transitions = {
  new: ["qualified", "lost"], qualified: ["contacted", "lost"], contacted: ["won", "lost"], won: [], lost: [],
};

function trim(value, size, label, allowEmpty = false) {
  require(typeof value === "string" && value.length <= size && (allowEmpty || value.trim().length > 0) &&
    !/\u0000/u.test(value), 400, "Invalid " + label + ".");
  return value.trim();
}

export function openLeads({ path, receiptSecret, crm, now = Date.now }) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS leads (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE,
      fingerprint TEXT NOT NULL, source TEXT NOT NULL, message TEXT NOT NULL, contact_id INTEGER, owner_id INTEGER,
      state TEXT NOT NULL, follow_up TEXT, version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      actor_id INTEGER NOT NULL, action TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS lead_history ON history(lead_id,id DESC);
  `);
  const fetchLead = db.prepare("SELECT * FROM leads WHERE id=?");
  const fetchRequest = db.prepare("SELECT * FROM leads WHERE request_id=?");
  const insert = db.prepare(`INSERT INTO leads(request_id,fingerprint,source,message,state,version,created_at,updated_at)
    VALUES(?,?,?,?,'receiving',1,?,?) RETURNING *`);
  const finish = db.prepare("UPDATE leads SET contact_id=?,state='new',version=version+1,updated_at=? WHERE id=? AND state='receiving'");
  const save = db.prepare("UPDATE leads SET owner_id=?,state=?,follow_up=?,version=version+1,updated_at=? WHERE id=? AND version=? RETURNING *");
  const log = db.prepare("INSERT INTO history(lead_id,actor_id,action,note,at) VALUES(?,?,?,?,?)");
  const stamp = () => new Date(now()).toISOString();
  const deliveries = new Map();

  function tx(operation) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  function visible(actor, id, write = false) {
    const manage = allowed(actor, "leads.manage");
    const canWrite = manage || allowed(actor, "leads.write");
    require(write ? canWrite : canWrite || allowed(actor, "leads.read"), 403, "Lead permission is required.");
    const row = fetchLead.get(id);
    require(row && (manage || row.owner_id === actor.id), 404, "Lead was not found.");
    return row;
  }

  function publicFields(row) {
    const { fingerprint, ...view } = row;
    return view;
  }

  return {
    async intake({ request_id, email, name, consent, consent_version, source, message }) {
      const address = trim(email, 254, "email").toLowerCase();
      const label = trim(name, 160, "name");
      const description = trim(message, 3000, "inquiry");
      require(emailPattern.test(address) && typeof request_id === "string" && uuid.test(request_id) &&
        typeof source === "string" && key.test(source) && consent === true && typeof consent_version === "string" &&
        key.test(consent_version), 400, "Provide a valid lead receipt and affirmative consent.");
      const fingerprint = createHmac("sha256", receiptSecret).update(JSON.stringify([address, label, description, source, consent_version])).digest("hex");
      const row = tx(() => {
        const prior = fetchRequest.get(request_id);
        if (prior) {
          require(prior.fingerprint === fingerprint, 409, "This request was already used.");
          return prior;
        }
        return insert.get(request_id, fingerprint, source, description, stamp(), stamp());
      });
      if (row.contact_id) return { received: true, lead_id: row.id, contact_id: row.contact_id, reused: true };
      const pending = deliveries.get(request_id);
      if (pending) return { ...await pending, reused: true };
      const delivery = Promise.resolve().then(async () => {
        const result = await crm({ event_id: request_id, email: address, name: label, consent: true, consent_version });
        require(positive(result?.contact_id), 503, "The CRM did not confirm receipt.");
        return tx(() => {
          const updated = finish.run(result.contact_id, stamp(), row.id).changes === 1;
          const current = fetchLead.get(row.id);
          require(current.contact_id === result.contact_id, 409, "The lead and CRM receipts do not match.");
          if (updated) log.run(row.id, 0, "received", "", stamp());
          return { received: true, lead_id: row.id, contact_id: current.contact_id, reused: !updated };
        });
      });
      deliveries.set(request_id, delivery);
      try { return await delivery; }
      finally { deliveries.delete(request_id); }
    },
    get(actor, id) {
      return { lead: publicFields(visible(actor, id)), history: db.prepare("SELECT * FROM history WHERE lead_id=? ORDER BY id DESC LIMIT 100").all(id) };
    },
    list(actor, options) { return this.queue(actor,options).items; },
    queue(actor, { due = false, state = "", before = null, limit = 100, owner = null, source = "",
      followFrom = null, followUntil = null, missingFollowUp = false, summary = false } = {}) {
      const manager = allowed(actor, "leads.manage");
      require(manager || allowed(actor, "leads.read") || allowed(actor, "leads.write"), 403, "Lead permission is required.");
      require(state === "" || Object.hasOwn(transitions, state) || state === "receiving", 400, "Unknown lead state.");
      const validTime = value => value === null || (Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000);
      require((before === null || positive(before)) && positive(limit) && limit <= 101 &&
        (owner === null || owner === "unassigned" || positive(owner)) && (source === "" || key.test(source)) &&
        validTime(followFrom) && validTime(followUntil) && (followFrom === null || followUntil === null || followFrom < followUntil) &&
        typeof missingFollowUp === "boolean" && typeof summary === "boolean", 400, "Invalid lead queue filter.");
      const from = followFrom === null ? null : new Date(followFrom).toISOString();
      const until = followUntil === null ? null : new Date(followUntil).toISOString();
      const matching = `FROM leads WHERE (? OR owner_id=?) AND (?='' OR state=?)
        AND (?=0 OR (follow_up IS NOT NULL AND follow_up<=? AND state NOT IN ('won','lost')))
        AND (? IS NULL OR (?='unassigned' AND owner_id IS NULL) OR owner_id=?)
        AND (?='' OR source=?) AND (? IS NULL OR follow_up>=?) AND (? IS NULL OR follow_up<?)
        AND (?=0 OR (follow_up IS NULL AND state NOT IN ('receiving','won','lost')))`;
      const bindings = [Number(manager),actor.id,state,state,Number(due),stamp(),owner,owner,owner,source,source,from,from,
        until,until,Number(missingFollowUp)];
      const items = db.prepare("SELECT * " + matching + " AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT ?")
        .all(...bindings,before,before,limit).map(publicFields);
      return { items, ...(summary && { states: db.prepare("SELECT state,COUNT(*) AS count " + matching + " GROUP BY state ORDER BY state").all(...bindings) }) };
    },
    update(actor, id, input) {
      return tx(() => {
        const row = visible(actor, id, true);
        require(row.state !== "receiving" && row.version === input.expected_version, 409, "Lead changed or awaits CRM confirmation.");
        const state = input.state ?? row.state;
        require(Object.hasOwn(transitions, state) && (state === row.state || transitions[row.state].includes(state)), 409, "Invalid qualification transition.");
        let owner = row.owner_id;
        if (Object.hasOwn(input, "owner_id")) {
          require(allowed(actor, "leads.manage") && (input.owner_id === null || positive(input.owner_id)),
            403, "A lead manager must assign owners.");
          owner = input.owner_id;
        }
        let followUp = row.follow_up;
        if (Object.hasOwn(input, "follow_up")) {
          const date = parseIsoInstant(input.follow_up, { allowDate: true });
          require(input.follow_up === null || Number.isFinite(date), 400, "Follow-up requires an ISO date or null.");
          followUp = input.follow_up === null ? null : new Date(date).toISOString();
        }
        const note = input.note === undefined ? "" : trim(input.note, 4000, "note", true);
        const updated = save.get(owner, state, followUp, stamp(), id, row.version);
        const action = state !== row.state ? state : owner !== row.owner_id ? "assigned" : followUp !== row.follow_up ? "follow_up" : "note";
        log.run(id, actor.id, action, note, stamp());
        return publicFields(updated);
      });
    },
    stats() {
      return { leads: db.prepare("SELECT count(*) AS total FROM leads WHERE state<>'receiving'").get().total,
        due: db.prepare(`SELECT count(*) AS total FROM leads WHERE follow_up IS NOT NULL AND follow_up<=? AND state NOT IN ('won','lost')`)
          .get(stamp()).total };
    },
    close() { db.close(); },
  };
}
