import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class PrivacyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (condition, status, message) => { if (!condition) throw new PrivacyError(status, message); };
const day = 86_400_000;
const slug = /^[a-z][a-z0-9_-]{0,47}$/u;
const id = (value) => Number.isSafeInteger(value) && value > 0;
const defaultRetention = { consent_days: 365, requests_days: 365, audit_days: 365 };
const retentionFields = Object.keys(defaultRetention);
const profileFields = ["id", "user_key", "username", "email", "display_name", "first_name", "last_name"];
const reasons = ["duplicate", "outside_scope", "identity_mismatch", "other"];
const requestStates = ["requested", "approved", "denied", "completed"];
const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function permitted(actor, permission) {
  return actor.permissions?.some((name) => name === "*" || name === permission ||
    (typeof name === "string" && name.endsWith(".*") && permission.startsWith(name.slice(0, -1))));
}
function staff(actor) { return permitted(actor, "privacy.read") || permitted(actor, "privacy.manage"); }
function manager(actor) { check(permitted(actor, "privacy.manage"), 403, "Privacy manager permission is required."); }

function string(value, length, name) {
  check(typeof value === "string" && value.trim().length && value.length <= length &&
    !/[\u0000-\u001f\u007f]/u.test(value), 400, "Invalid " + name + ".");
  return value.trim();
}

function policyInput(purposes, retention) {
  check(Array.isArray(purposes) && purposes.length <= 20, 400, "Define up to 20 optional purposes.");
  const entries = Array.from(purposes, (item) => {
    check(item && typeof item === "object" && !Array.isArray(item) &&
      Object.keys(item).length === 3 && typeof item.key === "string" && slug.test(item.key), 400, "Invalid purpose key.");
    return { key: item.key, label: string(item.label, 100, "purpose label"), description: string(item.description, 600, "purpose description") };
  });
  check(new Set(entries.map((item) => item.key)).size === entries.length, 400, "Purpose keys must be distinct.");
  check(retention && typeof retention === "object" && !Array.isArray(retention) && Object.keys(retention).length === retentionFields.length,
    400, "Configure consent, requests and audit retention.");
  const limits = Object.fromEntries(retentionFields.map((name) => {
    const value = retention[name];
    check(Number.isSafeInteger(value) && value >= 30 && value <= 3650, 400, "Retention limits must be 30 to 3,650 days.");
    return [name, value];
  }));
  return { purposes: entries, retention: limits };
}

export function openPrivacy({ path, retentionSecret, now = Date.now, stores = [] }) {
  check(Array.isArray(stores) && stores.length <= 64 && new Set(stores).size === stores.length &&
    Array.from(stores).every(key => typeof key === "string" && slug.test(key)), 400, "Choose unique external store keys.");
  const requiredStores = [...stores].sort();
  check(typeof retentionSecret === "string" && retentionSecret.length >= 32, 400, "Set a private retention signing secret.");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS policies (
      version INTEGER PRIMARY KEY AUTOINCREMENT, purposes TEXT NOT NULL, retention TEXT NOT NULL, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, subject INTEGER NOT NULL, policy INTEGER NOT NULL,
      grants TEXT NOT NULL, recorded_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS subject_consent ON consents(subject,id DESC);
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY, subject INTEGER NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
      version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      reason TEXT, consumed INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS request_stores (
      request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      store TEXT NOT NULL, digest TEXT, recorded_at INTEGER, PRIMARY KEY(request_id,store)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_request ON requests(subject,kind) WHERE state IN ('requested','approved');
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, actor INTEGER NOT NULL, action TEXT NOT NULL,
      resource TEXT NOT NULL, recorded_at INTEGER NOT NULL
    ) STRICT;
  `);
  const readPolicy = db.prepare("SELECT * FROM policies ORDER BY version DESC LIMIT 1");
  const readConsent = db.prepare("SELECT * FROM consents WHERE subject=? ORDER BY id DESC LIMIT 1");
  const readRequest = db.prepare("SELECT * FROM requests WHERE id=?");
  const audit = db.prepare("INSERT INTO audit(actor,action,resource,recorded_at) VALUES(?,?,?,?)");
  const setRequest = db.prepare("UPDATE requests SET state=?,version=version+1,updated_at=?,reason=?,consumed=? WHERE id=? AND version=?");
  const addAudit = (actor, action, resource = "") => audit.run(actor.id, action, String(resource), now());
  const asConsent = ({ id: revision, policy, grants, recorded_at }) => ({ revision, policy, grants: JSON.parse(grants), recorded_at });
  const policy = () => {
    const row = readPolicy.get();
    return row ? { version: row.version, purposes: JSON.parse(row.purposes), retention: JSON.parse(row.retention), created_at: row.created_at }
      : { version: 0, purposes: [], retention: defaultRetention, created_at: null };
  };

  function tx(operation) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function owned(actor, requestId, privileged = false) {
    const row = readRequest.get(requestId);
    check(row && (row.subject === actor.id || (privileged && staff(actor))), 404, "Privacy request was not found.");
    return row;
  }
  function next(row, expected, state, reason, consumed = null) {
    check(id(expected) && row.version === expected, 409, "Privacy request changed.");
    setRequest.run(state, now(), reason, consumed, row.id, expected);
    return readRequest.get(row.id);
  }

  return {
    policy,
    updatePolicy(actor, { expected_version, purposes, retention }) {
      manager(actor);
      const definition = policyInput(purposes, retention);
      return tx(() => {
        check(policy().version === expected_version, 409, "Privacy policy changed.");
        const row = db.prepare("INSERT INTO policies(purposes,retention,created_at) VALUES(?,?,?) RETURNING version")
          .get(JSON.stringify(definition.purposes), JSON.stringify(definition.retention), now());
        addAudit(actor, "policy.published", row.version);
        return policy();
      });
    },
    currentConsent(actor) {
      const active = policy();
      const last = readConsent.get(actor.id);
      const valid = last?.policy === active.version && last.recorded_at >= now() - active.retention.consent_days * day;
      return { policy: active.version, revision: last?.id ?? 0, effective: valid ? JSON.parse(last.grants) : [] };
    },
    recordConsent(actor, { expected_policy, expected_revision, grants }) {
      check(Array.isArray(grants) && grants.length <= 20 && Array.from(grants).every((key) => typeof key === "string") &&
        new Set(grants).size === grants.length, 400, "Consent grants must be explicit distinct purpose keys.");
      return tx(() => {
        const active = policy();
        check(active.version > 0 && active.version === expected_policy, 409, "Review the current policy before giving consent.");
        const last = readConsent.get(actor.id);
        check((last?.id ?? 0) === expected_revision, 409, "Consent was changed by another session.");
        const supported = new Set(active.purposes.map((item) => item.key));
        check(grants.every((key) => supported.has(key)), 400, "Unknown consent purpose.");
        const row = db.prepare("INSERT INTO consents(subject,policy,grants,recorded_at) VALUES(?,?,?,?) RETURNING *")
          .get(actor.id, active.version, JSON.stringify([...grants].sort()), now());
        addAudit(actor, grants.length ? "consent.recorded" : "consent.withdrawn", row.id);
        return asConsent(row);
      });
    },
    request(actor, kind) {
      check(kind === "export" || kind === "deletion", 400, "Request export or deletion.");
      return tx(() => {
        const existing = db.prepare("SELECT * FROM requests WHERE subject=? AND kind=? AND state IN ('requested','approved')")
          .get(actor.id, kind);
        if (existing) return { request: existing, reused: true };
        const row = db.prepare("INSERT INTO requests VALUES(?,?,?,'requested',1,?,?,NULL,NULL) RETURNING *")
          .get(randomUUID(), actor.id, kind, now(), now());
        const insert = db.prepare("INSERT INTO request_stores(request_id,store) VALUES(?,?)");
        for (const key of requiredStores) insert.run(row.id,key);
        addAudit(actor, "request.opened", row.id);
        return { request: row, reused: false };
      });
    },
    list(actor, offset, all, { state = null, kind = null, lookahead = false, before = null, limit = 100 } = {}) {
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 100_000, 400, "Invalid request offset.");
      check(Number.isInteger(limit) && limit >= 1 && limit <= 100, 400, "Use a request page size from 1 to 100.");
      if (all) check(staff(actor), 403, "Privacy operator permission is required.");
      check(state === null || requestStates.includes(state), 400, "Invalid request state.");
      check(kind === null || ["export", "deletion"].includes(kind), 400, "Invalid request kind.");
      let cutoff = null;
      if (before !== null) {
        check(offset === 0 && typeof before === "string" && requestIdPattern.test(before), 400, "Invalid request cursor.");
        cutoff = db.prepare("SELECT created_at FROM requests WHERE id=? AND (? OR subject=?)").get(before,Number(all),actor.id);
        check(cutoff,404,"Request cursor was not found.");
      }
      const date = cutoff?.created_at ?? null;
      return db.prepare(`SELECT * FROM requests WHERE (? OR subject=?) AND (? IS NULL OR state=?) AND (? IS NULL OR kind=?)
        AND (? IS NULL OR created_at<? OR (created_at=? AND id>?)) ORDER BY created_at DESC,id LIMIT ? OFFSET ?`)
        .all(Number(all), actor.id, state, state, kind, kind, date,date,date,before,limit + Number(lookahead),offset);
    },
    requestSummary(actor, all, overdueDays) {
      if (all) check(staff(actor), 403, "Privacy operator permission is required.");
      check(Number.isInteger(overdueDays) && overdueDays >= 1 && overdueDays <= 365,400,"Use an age of 1 to 365 days.");
      const counts = Object.fromEntries(requestStates.map(state => [state,0]));
      const rows = db.prepare(`SELECT state,count(*) AS count,coalesce(sum(CASE WHEN created_at<=? THEN 1 ELSE 0 END),0) AS aged
        FROM requests WHERE (? OR subject=?) GROUP BY state`).all(now() - overdueDays * day,Number(all),actor.id);
      for (const {state,count} of rows) counts[state] = count;
      return { counts, open_at_least_days:overdueDays, open_aged:rows.filter(row=>["approved","requested"].includes(row.state)).reduce((sum,row)=>sum+row.aged,0) };
    },
    actions(actor, requestId) {
      const row = owned(actor,requestId,true);
      const own = actor.id === row.subject;
      const actions = [];
      if (!own && permitted(actor,"privacy.manage") && row.state === "requested") actions.push("approve","deny");
      if (["approved","completed"].includes(row.state)) {
        if (own && row.kind === "export") actions.push("export");
        if (!own && row.kind === "deletion" && permitted(actor,"privacy.manage")) actions.push("erase");
      }
      return { version:row.version, actions };
    },
    coverage(actor, requestId) {
      check(staff(actor), 403, "Privacy operator permission is required.");
      const row = owned(actor, requestId, true);
      const items = db.prepare("SELECT store,digest,recorded_at FROM request_stores WHERE request_id=? ORDER BY store").all(row.id);
      const complete = items.length > 0 && items.every(item => item.digest !== null);
      return { request_id:row.id, local_state:row.state, stores:items,
        external_state: !items.length ? "not_evaluated" : complete ? "receipts_recorded" : "pending" };
    },
    erasurePlan(actor, requestId, {store, expected_version, apply}) {
      manager(actor);
      check(apply === true && typeof store === "string" && slug.test(store), 400, "Confirm the external store.");
      const row = owned(actor, requestId, true);
      check(row.subject !== actor.id, 403, "A manager cannot execute their own deletion.");
      check(row.state === "completed" && row.kind === "deletion" && row.version === expected_version,
        409, "Review the completed local deletion.");
      const item = db.prepare("SELECT digest FROM request_stores WHERE request_id=? AND store=?").get(row.id,store);
      check(item, 404, "Store not declared on this request.");
      return { request_id: row.id, subject: row.subject, through_ms: row.created_at, store, digest: item.digest };
    },
    recordReceipt(actor, requestId, {store, digest, expected_version}, gateway = false) {
      manager(actor);
      check(typeof store === "string" && slug.test(store) && typeof digest === "string" &&
        /^[0-9a-f]{64}$/u.test(digest), 400, "Provide a store key and a SHA-256 receipt digest.");
      return tx(() => {
        const row = owned(actor, requestId, true);
        check(row.subject !== actor.id, 403, "A reviewer cannot attest their own request.");
        check(row.state === "completed" && expected_version === row.version, 409, "Review the current completed local action.");
        const item = db.prepare("SELECT digest FROM request_stores WHERE request_id=? AND store=?").get(row.id,store);
        check(item, 404, "This store was not declared for the request.");
        check(!item.digest || item.digest === digest, 409, "A different receipt has already been recorded.");
        if (!item.digest) {
          db.prepare("UPDATE request_stores SET digest=?, recorded_at=? WHERE request_id=? AND store=?")
            .run(digest,now(),row.id,store);
          addAudit(actor,gateway ? "request.gateway_receipt" : "request.receipt",row.id + ":" + store);
        }
        return { request_id:row.id,store,reused:Boolean(item.digest) };
      });
    },
    detail(actor, requestId) { return owned(actor, requestId, true); },
    decide(actor, requestId, { expected_version, decision, reason }) {
      manager(actor);
      check(decision === "approve" || (decision === "deny" && reasons.includes(reason)), 400, "Invalid privacy disposition.");
      return tx(() => {
        const row = owned(actor, requestId, true);
        check(row.subject !== actor.id, 403, "A reviewer cannot decide their own request.");
        check(row.state === "requested", 409, "Only open requests can be reviewed.");
        const approved = decision === "approve";
        const result = next(row, expected_version, approved ? "approved" : "denied", approved ? null : reason);
        addAudit(actor, approved ? "request.approved" : "request.denied", row.id);
        return result;
      });
    },
    export(actor, requestId) {
      return tx(() => {
        const row = owned(actor, requestId);
        check(row.kind === "export" && ["approved", "completed"].includes(row.state), 409, "An approved export is required.");
        const consentLimit = 2000;
        const requestLimit = 1000;
        const consents = db.prepare("SELECT id,policy,grants,recorded_at FROM consents WHERE subject=? ORDER BY id DESC LIMIT ?")
          .all(actor.id, consentLimit + 1);
        const requests = db.prepare("SELECT * FROM requests WHERE subject=? ORDER BY created_at DESC,id LIMIT ?")
          .all(actor.id, requestLimit + 1);
        const data = {
          scope: ["cms_profile", "privacy_manager.consent", "privacy_manager.requests"],
          subject: Object.fromEntries(profileFields.filter((key) => Object.hasOwn(actor, key)).map((key) => [key, actor[key]])),
          consents: consents.slice(0, consentLimit).map(asConsent),
          requests: requests.slice(0, requestLimit),
          truncated: consents.length > consentLimit || requests.length > requestLimit,
        };
        if (row.state === "approved") {
          const complete = next(row, row.version, "completed", null);
          data.requests = data.requests.map((item) => item.id === row.id ? complete : item);
          addAudit(actor, "request.exported", row.id);
        }
        return data;
      });
    },
    erase(actor, requestId, { expected_version, apply }) {
      manager(actor);
      check(apply === true, 400, "Explicit deletion confirmation is required.");
      return tx(() => {
        const row = owned(actor, requestId, true);
        check(row.subject !== actor.id, 403, "A reviewer cannot execute their own deletion request.");
        check(row.kind === "deletion" && ["approved", "completed"].includes(row.state), 409, "An approved deletion is required.");
        const receipt = { request_id: row.id, scope: "privacy_manager.consent", external_state: "not_evaluated" };
        if (row.state === "completed") return { ...receipt, erased: row.consumed, reused: true };
        check(row.version === expected_version, 409, "Privacy request changed.");
        const erased = db.prepare("DELETE FROM consents WHERE subject=?").run(row.subject).changes;
        next(row, expected_version, "completed", null, erased);
        addAudit(actor, "request.local_consent_erased", row.id);
        return { ...receipt, erased, reused: false };
      });
    },
    audit(actor, offset) {
      check(staff(actor), 403, "Privacy operator permission is required.");
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 100_000, 400, "Invalid audit offset.");
      return db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100 OFFSET ?").all(offset);
    },
    retention(actor, { expected_policy, apply = false, signature }) {
      manager(actor);
      check(typeof apply === "boolean", 400, "Explicit retention confirmation is required.");
      return tx(() => {
        const current = policy();
        check(current.version > 0 && current.version === expected_policy, 409, "The retention policy changed.");
        const clock = now();
        const sampled = [
          db.prepare("SELECT id FROM consents WHERE recorded_at<? ORDER BY id LIMIT 101").all(clock - current.retention.consent_days * day),
          db.prepare("SELECT id, (SELECT COUNT(*) FROM request_stores WHERE request_id=requests.id AND digest IS NOT NULL) AS receipts FROM requests WHERE state IN ('completed','denied') AND updated_at<? ORDER BY updated_at,id LIMIT 101")
            .all(clock - current.retention.requests_days * day),
          db.prepare("SELECT id FROM audit WHERE recorded_at<? ORDER BY id LIMIT 101").all(clock - current.retention.audit_days * day),
        ];
        const candidates = sampled.map(rows=>rows.slice(0,100));
        const plan = createHmac("sha256", retentionSecret).update(JSON.stringify([current.version, candidates])).digest("hex");
        if (apply) {
          check(typeof signature === "string" && /^[a-f0-9]{64}$/u.test(signature) &&
            timingSafeEqual(Buffer.from(plan), Buffer.from(signature)), 409, "Refresh the retention plan before applying.");
          const removals = ["consents", "requests", "audit"].map((table) => db.prepare("DELETE FROM " + table + " WHERE id=?"));
          for (const [index, rows] of candidates.entries()) for (const row of rows) removals[index].run(row.id);
          addAudit(actor, "retention.applied", plan);
        }
        return { applied: apply, signature: plan, counts: { consents: candidates[0].length, requests: candidates[1].length, audit: candidates[2].length },
          more_available:{consents:sampled[0].length>100,requests:sampled[1].length>100,audit:sampled[2].length>100} };
      });
    },
    stats() {
      return { pending: db.prepare("SELECT count(*) AS total FROM requests WHERE state='requested'").get().total,
        approved: db.prepare("SELECT count(*) AS total FROM requests WHERE state='approved'").get().total };
    },
    close() { db.close(); },
  };
}
