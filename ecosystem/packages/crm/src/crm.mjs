import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class CrmError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (valid, status, message) => { if (!valid) throw new CrmError(status, message); };
const DAY = 86_400_000;
const slug = /^[a-z][a-z0-9_-]{0,63}$/u;
const eventId = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const email = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;
const owns = Object.hasOwn;

export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export function allows(actor, permission) {
  return actor.permissions?.some((value) => value === "*" || value === permission ||
    (typeof value === "string" && value.endsWith(".*") && permission.startsWith(value.slice(0, -1))));
}

function bounded(value, max, label, allowEmpty = false) {
  check(typeof value === "string" && value.length <= max && (allowEmpty || value.trim().length > 0) &&
    !/\u0000/u.test(value), 400, "Invalid " + label + ".");
  return value.trim();
}

function normalizedEmail(value) {
  const input = bounded(value, 254, "email");
  check(email.test(input), 400, "Provide a supported email address.");
  return input.toLowerCase();
}

function tags(value) {
  check(Array.isArray(value) && value.length <= 30 && value.every((item) => typeof item === "string" && slug.test(item)),
    400, "Tags must be a bounded list of slugs.");
  return [...new Set(value)].sort();
}

const searchKey = value => value.normalize("NFC").toLowerCase().normalize("NFC");

export function openCrm({ path, receiptSecret, now = Date.now }) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.function("search_key", { deterministic: true }, searchKey);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS organizations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      domain TEXT, created_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      owner_id INTEGER, organization_id INTEGER REFERENCES organizations(id), tags TEXT NOT NULL, version INTEGER NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS actions (id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, kind TEXT NOT NULL, details TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS contact_actions ON actions(contact_id,id DESC);
    CREATE TABLE IF NOT EXISTS intake_receipts (source TEXT NOT NULL, event_id TEXT NOT NULL,
      contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL, hash TEXT NOT NULL, PRIMARY KEY(source,event_id)) STRICT;
  `);
  const rowById = db.prepare("SELECT * FROM contacts WHERE id=?");
  const byEmail = db.prepare("SELECT * FROM contacts WHERE email=?");
  const addAction = db.prepare("INSERT INTO actions(contact_id,actor,kind,details,at) VALUES(?,?,?,?,?)");
  const insertContact = db.prepare(`INSERT INTO contacts(email,name,owner_id,organization_id,tags,version,created_at,updated_at)
    VALUES(?,?,?,?,?,1,?,?) RETURNING *`);
  const updateContact = db.prepare(`UPDATE contacts SET name=?,owner_id=?,organization_id=?,tags=?,
    version=version+1,updated_at=? WHERE id=? AND version=? RETURNING *`);
  const byOrg = db.prepare("SELECT id FROM organizations WHERE id=?");
  const view = (row) => ({ ...row, tags: JSON.parse(row.tags) });
  function manager(actor) { return allows(actor, "crm.manage"); }
  function canRead(actor) { return manager(actor) || allows(actor, "crm.read") || allows(actor, "crm.write"); }
  function canWrite(actor) { return manager(actor) || allows(actor, "crm.write"); }
  function authorized(actor, id, writing = false) {
    check(writing ? canWrite(actor) : canRead(actor), 403, "CRM permission is required.");
    const row = rowById.get(id);
    check(row && (manager(actor) || actor.id === row.owner_id), 404, "Contact was not found.");
    return row;
  }
  function tx(operation) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function organization(value) {
    if (value === undefined || value === null) return null;
    check(positive(value) && byOrg.get(value), 400, "Organization was not found.");
    return value;
  }

  return {
    capture({ source, event_id, email: address, name, consent, consent_version }) {
      check(typeof source === "string" && slug.test(source) && typeof event_id === "string" && eventId.test(event_id) &&
        consent === true && typeof consent_version === "string" && slug.test(consent_version), 400, "Invalid consent receipt.");
      const normalized = normalizedEmail(address);
      const label = bounded(name, 160, "contact name");
      const hash = createHmac("sha256", receiptSecret).update(JSON.stringify([normalized, label, consent_version])).digest("hex");
      return tx(() => {
        const prior = db.prepare("SELECT * FROM intake_receipts WHERE source=? AND event_id=?").get(source, event_id);
        if (prior) {
          check(prior.hash === hash, 409, "The source event was already used.");
          check(prior.contact_id !== null, 410, "The source record has expired.");
          return { contact_id: prior.contact_id, reused: true };
        }
        const current = now();
        const existing = byEmail.get(normalized);
        const contact = existing ?? insertContact.get(normalized, label, null, null, "[]", current, current);
        db.prepare("INSERT INTO intake_receipts VALUES(?,?,?,?)").run(source, event_id, contact.id, hash);
        addAction.run(contact.id, "integration:" + source, "opt_in", "Consent form " + consent_version, current);
        return { contact_id: contact.id, reused: false };
      });
    },
    create(actor, values) {
      check(canWrite(actor), 403, "CRM write permission is required.");
      const address = normalizedEmail(values.email);
      const name = bounded(values.name, 160, "contact name");
      const group = tags(values.tags ?? []);
      return tx(() => {
        check(!byEmail.get(address), 409, "Contact could not be created.");
        const current = now();
        const row = insertContact.get(address, name, actor.id, organization(values.organization_id), JSON.stringify(group), current, current);
        addAction.run(row.id, "user:" + actor.id, "created", "", current);
        return view(row);
      });
    },
    get(actor, id) {
      const row = authorized(actor, id);
      const actions = db.prepare("SELECT id,actor,kind,details,at FROM actions WHERE contact_id=? ORDER BY id DESC LIMIT 100").all(id);
      return { contact: view(row), actions };
    },
    list(actor, options) { return this.contactsPage(actor,options).contacts; },
    contactsPage(actor, { tag = "", organization = null, offset = 0, name = "", unassigned = false, allTags = [],
      after = null, limit = 100, summary = false } = {}) {
      check(canRead(actor), 403, "CRM read permission is required.");
      const search = searchKey(bounded(name, 100, "contact name filter", true));
      const tagList = tags(allTags);
      check((tag === "" || slug.test(tag)) && (organization === null || positive(organization)) &&
        Number.isSafeInteger(offset) && offset >= 0 && offset <= 50_000 && (after === null || (positive(after) && offset === 0)) &&
        positive(limit) && limit <= 100 && typeof unassigned === "boolean" && typeof summary === "boolean",400,"Invalid contact filters.");
      const matching = `FROM contacts c WHERE (? OR c.owner_id=?) AND
        (?='' OR EXISTS(SELECT 1 FROM json_each(c.tags) WHERE value=?))
        AND (? IS NULL OR c.organization_id=?) AND (?='' OR instr(search_key(c.name),?)>0)
        AND (?=0 OR c.owner_id IS NULL)
        AND NOT EXISTS(SELECT 1 FROM json_each(?) requested WHERE requested.value NOT IN (SELECT value FROM json_each(c.tags)))`;
      const filters = [Number(manager(actor)),actor.id,tag,tag,organization,organization,search,search,Number(unassigned),JSON.stringify(tagList)];
      const rows = db.prepare("SELECT c.* " + matching + " AND (? IS NULL OR c.id>?) ORDER BY c.id LIMIT ? OFFSET ?")
        .all(...filters,after,after,limit+1,offset);
      return { contacts: rows.slice(0,limit).map(view), next_after: rows.length > limit ? rows[limit-1].id : null,
        ...(summary && { total: db.prepare("SELECT COUNT(*) AS total " + matching).get(...filters).total }) };
    },
    update(actor, id, input) {
      return tx(() => {
        const row = authorized(actor, id, true);
        check(row.version === input.expected_version, 409, "Contact version changed.");
        const name = owns(input, "name") ? bounded(input.name, 160, "contact name") : row.name;
        if (owns(input, "owner_id")) check(manager(actor) && (input.owner_id === null || positive(input.owner_id)),
          403, "Only CRM managers may change an owner.");
        const owner = owns(input, "owner_id") ? input.owner_id : row.owner_id;
        const group = owns(input, "tags") ? JSON.stringify(tags(input.tags)) : row.tags;
        const org = owns(input, "organization_id") ? organization(input.organization_id) : row.organization_id;
        const updated = updateContact.get(name, owner, org, group, now(), id, row.version);
        addAction.run(id, "user:" + actor.id, "updated", "", now());
        return view(updated);
      });
    },
    record(actor, id, { expected_version, kind, details }) {
      const note = bounded(details, 4000, "activity");
      check(["note", "call", "email", "meeting"].includes(kind), 400, "Unsupported activity.");
      return tx(() => {
        const row = authorized(actor, id, true);
        check(row.version === expected_version, 409, "Contact version changed.");
        const updated = updateContact.get(row.name, row.owner_id, row.organization_id, row.tags, now(), id, row.version);
        addAction.run(id, "user:" + actor.id, kind, note, now());
        return view(updated);
      });
    },
    organizations(actor) {
      check(canRead(actor), 403, "CRM read permission is required.");
      return db.prepare("SELECT * FROM organizations ORDER BY name LIMIT 100").all();
    },
    createOrganization(actor, { name, domain = "" }) {
      check(manager(actor), 403, "CRM manager permission is required.");
      const label = bounded(name, 160, "organization name");
      const hostname = bounded(domain, 253, "domain", true).toLowerCase();
      check(hostname === "" || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(hostname), 400, "Invalid organization domain.");
      return tx(() => {
        check(!db.prepare("SELECT id FROM organizations WHERE name=? COLLATE NOCASE").get(label), 409, "Organization already exists.");
        return db.prepare("INSERT INTO organizations(name,domain,created_at) VALUES(?,?,?) RETURNING *").get(label, hostname || null, now());
      });
    },
    retention(actor, { days, apply = false }) {
      check(manager(actor), 403, "CRM manager permission is required.");
      check(Number.isSafeInteger(days) && days >= 30 && days <= 730 && typeof apply === "boolean", 400, "Retention must be 30 to 730 days.");
      const cutoff = now() - days * DAY;
      return tx(() => {
        const rows = db.prepare("SELECT id FROM contacts WHERE owner_id IS NULL AND updated_at<? ORDER BY id LIMIT 101").all(cutoff);
        const batch = rows.slice(0, 100);
        if (apply) {
          const remove = db.prepare("DELETE FROM contacts WHERE id=?");
          for (const { id } of batch) remove.run(id);
        }
        return { applied: apply, matched: batch.length, ...(rows.length > batch.length && { more_available: true }) };
      });
    },
    stats() {
      return { contacts: db.prepare("SELECT count(*) AS total FROM contacts").get().total,
        organizations: db.prepare("SELECT count(*) AS total FROM organizations").get().total };
    },
    close() { db.close(); },
  };
}
