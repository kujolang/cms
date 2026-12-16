import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class MembershipError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (condition, status, message) => { if (!condition) throw new MembershipError(status, message); };
const slug = /^[a-z][a-z0-9_-]{0,63}$/u;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
export const validKey = (value) => typeof value === "string" && slug.test(value);
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const permits = (actor, permission) => actor.permissions?.some((value) => value === "*" || value === permission ||
  (typeof value === "string" && value.endsWith(".*") && permission.startsWith(value.slice(0, -1))));
const rank = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 1000;
const day = 86_400_000;

function manage(actor) {
  check(permits(actor, "memberships.manage"), 403, "Membership manager permission is required.");
}

function text(value, max, label, optional = false) {
  check(typeof value === "string" && value.length <= max && (optional || value.trim().length > 0) &&
    !/\u0000/u.test(value), 400, "Invalid " + label + ".");
  return value.trim();
}

function instant(value) {
  check(typeof value === "string" && timestamp.test(value), 400, "Use an ISO-8601 time with an explicit time zone.");
  const time = Date.parse(value);
  const calendar = new Date(value.slice(0, 10) + "T00:00:00.000Z");
  check(Number.isFinite(time) && Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 10) === value.slice(0, 10),
    400, "Invalid calendar instant.");
  return time;
}

function portable(row) {
  return { key: row.key, title: row.title, summary: row.summary, updated_at: row.updated_at };
}

function privatePath(path) {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error("Memberships needs a private mode-0600 database file.");
}

const searchKey = value => value.normalize("NFC").toLowerCase().normalize("NFC");

export function openMemberships({ path, now = Date.now, subscriptionTiers = [] }) {
  check(Array.isArray(subscriptionTiers) && subscriptionTiers.length <= 100 &&
    subscriptionTiers.every(validKey) && new Set(subscriptionTiers).size === subscriptionTiers.length,
  400, "Configure distinct subscription tier keys.");
  const sourceTiers = new Set(subscriptionTiers);
  const sourceTierJson = JSON.stringify(subscriptionTiers);
  privatePath(path);
  const db = new DatabaseSync(path);
  db.function("search_key", { deterministic: true }, searchKey);
  db.exec(`PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS tiers (key TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL,
      rank INTEGER NOT NULL,active INTEGER NOT NULL,version INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,subject INTEGER NOT NULL,
      tier TEXT NOT NULL REFERENCES tiers(key),starts_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
      issuer INTEGER NOT NULL,created_at INTEGER NOT NULL,starts_explicit INTEGER NOT NULL,revoked_at INTEGER,version INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS member_grants ON grants(subject,expires_at,starts_at);
    CREATE TABLE IF NOT EXISTS subscription_grants (id TEXT PRIMARY KEY,subject INTEGER NOT NULL,
      tier TEXT NOT NULL REFERENCES tiers(key),active_until INTEGER,revision INTEGER NOT NULL,updated_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS member_subscriptions ON subscription_grants(subject,active_until);
    CREATE TABLE IF NOT EXISTS resources (key TEXT PRIMARY KEY,title TEXT NOT NULL,summary TEXT NOT NULL,body TEXT NOT NULL,
      rule TEXT NOT NULL,active INTEGER NOT NULL,version INTEGER NOT NULL,updated_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT,actor INTEGER NOT NULL,
      action TEXT NOT NULL,resource TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
  `);
  const getTier = db.prepare("SELECT * FROM tiers WHERE key=?");
  const getGrant = db.prepare("SELECT * FROM grants WHERE id=?");
  const findGrant = db.prepare("SELECT * FROM grants WHERE request_id=?");
  const getSubscription = db.prepare("SELECT * FROM subscription_grants WHERE id=?");
  const getResource = db.prepare("SELECT * FROM resources WHERE key=?");
  const audit = db.prepare("INSERT INTO audit(actor,action,resource,at) VALUES(?,?,?,?)");
  const addAudit = (actor, action, resource) => audit.run(actor.id, action, resource, now());
  const validTiers = db.prepare(`SELECT key,rank,max(until_ms) AS until_ms FROM (SELECT t.key,t.rank,g.expires_at AS until_ms FROM grants g JOIN tiers t ON t.key=g.tier
    WHERE g.subject=? AND g.starts_at<=? AND g.expires_at>? AND g.revoked_at IS NULL AND t.active=1
    UNION ALL SELECT t.key,t.rank,s.active_until AS until_ms FROM subscription_grants s JOIN tiers t ON t.key=s.tier
    WHERE s.subject=? AND s.active_until>? AND t.active=1 AND t.key IN (SELECT value FROM json_each(?))
    ) GROUP BY key,rank ORDER BY rank,key`);
  const entitled = (subject, current) => validTiers.all(subject, current, current, subject, current, sourceTierJson);
  const effective = (subject, current) => entitled(subject,current).map(({key,rank})=>({key,rank}));
  const tierView = (row) => ({ ...row, active: row.active === 1 });

  function tx(operation, write = true) {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try { const value = operation(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  function ruleView(row, tiers) {
    if (!row?.active) return false;
    const rule = JSON.parse(row.rule);
    if (rule.mode === "minimum_rank") return tiers.some((tier) => tier.rank >= rule.rank);
    if (rule.mode === "tiers") return tiers.some((tier) => rule.keys.includes(tier.key));
    return false;
  }

  return {
    publicTiers() {
      return db.prepare("SELECT key,name,description,rank FROM tiers WHERE active=1 ORDER BY rank,key").all();
    },
    tiers(actor) {
      manage(actor);
      return db.prepare("SELECT * FROM tiers ORDER BY rank,key LIMIT 100").all().map(tierView);
    },
    setTier(actor, input) {
      manage(actor);
      check(validKey(input.key) && rank(input.rank) && typeof input.active === "boolean", 400, "Invalid membership tier.");
      const name = text(input.name, 120, "tier name");
      const description = text(input.description ?? "", 1000, "tier description", true);
      return tx(() => {
        const current = getTier.get(input.key);
        check((current?.version ?? 0) === input.expected_version, 409, "Membership tier changed.");
        check(current || db.prepare("SELECT count(*) AS n FROM tiers").get().n < 100, 409, "Tier limit reached.");
        const saved = db.prepare(`INSERT INTO tiers VALUES(?,?,?,?,?,1) ON CONFLICT(key) DO UPDATE SET
          name=excluded.name,description=excluded.description,rank=excluded.rank,active=excluded.active,version=version+1 RETURNING *`)
          .get(input.key, name, description, input.rank, Number(input.active));
        addAudit(actor, current ? "tier.updated" : "tier.created", input.key);
        return tierView(saved);
      });
    },
    grant(actor, input) {
      manage(actor);
      check(positive(input.subject) && validKey(input.tier) && typeof input.request_id === "string" && uuid.test(input.request_id),
        400, "A valid CMS identity, tier, and request UUID are required.");
      const expires = instant(input.expires_at);
      const begins = input.starts_at === undefined ? null : instant(input.starts_at);
      const request = input.request_id.toLowerCase();
      return tx(() => {
        const previous = findGrant.get(request);
        if (previous) {
          check(previous.subject === input.subject && previous.tier === input.tier && previous.expires_at === expires &&
            (begins === null ? !previous.starts_explicit : previous.starts_explicit && previous.starts_at === begins), 409, "Grant receipt was already used.");
          return { grant: previous, reused: true };
        }
        const current = now();
        const start = begins ?? current;
        check(expires > start && expires > current && expires < current + 3650 * day, 400, "Grant expiry must be in the future and after its start.");
        check(getTier.get(input.tier)?.active === 1, 409, "An active membership tier is required.");
        const row = db.prepare("INSERT INTO grants VALUES(?,?,?,?,?,?,?,?,?,NULL,1) RETURNING *")
          .get(randomUUID(), request, input.subject, input.tier, start, expires, actor.id, current, Number(begins !== null));
        addAudit(actor, "grant.created", row.id);
        return { grant: row, reused: false };
      });
    },
    syncSubscription(subscriptionId, input) {
      check(typeof subscriptionId === "string" && /^[a-z0-9_-]{2,128}$/iu.test(subscriptionId) &&
        positive(input.subject) && validKey(input.tier) && positive(input.revision) &&
        Object.hasOwn(input, "active_until"), 400, "Invalid subscription entitlement snapshot.");
      const until = input.active_until === null ? null : instant(input.active_until);
      return tx(() => {
        const previous = getSubscription.get(subscriptionId);
        check(!previous || previous.subject === input.subject, 409, "A subscription cannot change its CMS subject.");
        const current = now();
        const active = (snapshot) => snapshot.active_until > current &&
          sourceTiers.has(snapshot.tier) && getTier.get(snapshot.tier)?.active === 1;
        if (previous && input.revision < previous.revision) {
          return { applied: false, stale: true, revision: previous.revision, active: active(previous) };
        }
        if (previous && previous.revision === input.revision) {
          check(previous.tier === input.tier && previous.active_until === until, 409, "This subscription revision already has different terms.");
          return { applied: false, stale: false, revision: previous.revision, active: active(previous) };
        }
        const enabled = sourceTiers.has(input.tier);
        const revokingExisting = previous?.tier === input.tier && (until === null || until <= current);
        check(enabled || revokingExisting, 403, "The subscription is outside its allowed membership tiers.");
        const tier = getTier.get(input.tier);
        check(tier && ((until === null || until <= current) || tier.active === 1), 409, "An active mapped tier is required.");
        check(until === null || until < current + 3650 * day, 400, "Subscription expiry exceeds the supported horizon.");
        const row = db.prepare(`INSERT INTO subscription_grants VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
          tier=excluded.tier,active_until=excluded.active_until,revision=excluded.revision,updated_at=excluded.updated_at RETURNING *`)
          .get(subscriptionId, input.subject, input.tier, until, input.revision, current);
        addAudit({ id: 0 }, "subscription.synced", subscriptionId);
        return { applied: true, stale: false, revision: row.revision, active: active(row) };
      });
    },
    revoke(actor, grantId, { expected_version }) {
      manage(actor);
      return tx(() => {
        const row = getGrant.get(grantId);
        check(row, 404, "Grant was not found.");
        if (row.revoked_at !== null) return row;
        check(row.version === expected_version, 409, "Membership grant changed.");
        const saved = db.prepare("UPDATE grants SET revoked_at=?,version=version+1 WHERE id=? RETURNING *")
          .get(now(), grantId);
        addAudit(actor, "grant.revoked", grantId);
        return saved;
      });
    },
    grants(actor, subject, offset = 0) {
      manage(actor);
      check(positive(subject) && Number.isSafeInteger(offset) && offset >= 0 && offset <= 10_000, 400, "Invalid grant filters.");
      return db.prepare("SELECT * FROM grants WHERE subject=? ORDER BY created_at DESC,id LIMIT 100 OFFSET ?").all(subject, offset);
    },
    account(actor) {
      const current = now();
      const history = db.prepare(`SELECT id,tier,starts_at,expires_at,created_at,revoked_at FROM grants
        WHERE subject=? ORDER BY created_at DESC,id LIMIT 100`).all(actor.id);
      const subscriptions = db.prepare(`SELECT tier,active_until,updated_at FROM subscription_grants
        WHERE subject=? ORDER BY updated_at DESC,id LIMIT 100`).all(actor.id);
      return { tiers: effective(actor.id, current), grants: history, subscriptions };
    },
    setResource(actor, input) {
      manage(actor);
      check(validKey(input.key) && typeof input.active === "boolean", 400, "Invalid resource identity.");
      const title = text(input.title, 200, "resource title");
      const summary = text(input.summary ?? "", 500, "resource summary", true);
      const body = text(input.body, 32_768, "resource text");
      const value = input.rule;
      check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 2,
        400, "Declare one access rule.");
      return tx(() => {
        const current = getResource.get(input.key);
        check((current?.version ?? 0) === input.expected_version, 409, "Membership resource changed.");
        check(current || db.prepare("SELECT count(*) AS n FROM resources").get().n < 1000, 409, "Resource limit reached.");
        let rule;
        if (value.mode === "minimum_rank" && rank(value.rank)) rule = { mode: value.mode, rank: value.rank };
        if (value.mode === "tiers" && Array.isArray(value.keys) && value.keys.length > 0 && value.keys.length <= 30 &&
            new Set(value.keys).size === value.keys.length && value.keys.every((key) => validKey(key) && getTier.get(key))) {
          rule = { mode: value.mode, keys: [...value.keys].sort() };
        }
        check(rule, 400, "Use a supported tier rule with existing tier keys or a minimum rank.");
        const result = db.prepare(`INSERT INTO resources VALUES(?,?,?,?,?,?,1,?) ON CONFLICT(key) DO UPDATE SET
          title=excluded.title,summary=excluded.summary,body=excluded.body,rule=excluded.rule,
          active=excluded.active,version=version+1,updated_at=excluded.updated_at RETURNING key,version`)
          .get(input.key, title, summary, body, JSON.stringify(rule), Number(input.active), now());
        addAudit(actor, current ? "resource.updated" : "resource.created", input.key);
        return result;
      });
    },
    readResource(actor, resourceKey) {
      check(validKey(resourceKey), 404, "Membership resource was not found.");
      return tx(() => {
        const current = now();
        const row = getResource.get(resourceKey);
        check(ruleView(row, effective(actor.id, current)), 404, "Membership resource was not found.");
        return { ...portable(row), body: row.body };
      }, false);
    },
    listResources(actor) {
      return tx(() => {
        const current = now();
        const memberTiers = effective(actor.id, current);
        return db.prepare("SELECT key,title,summary,rule,active,updated_at FROM resources WHERE active=1 ORDER BY key")
          .all().filter((row) => ruleView(row, memberTiers)).slice(0, 100).map(portable);
      }, false);
    },
    explainAccess(actor, subject, key) {
      manage(actor);
      check(positive(subject) && validKey(key), 400, "Select a CMS account and resource.");
      return tx(() => {
        const row = getResource.get(key);
        check(row, 404, "Membership resource was not found.");
        const current = now();
        const tiers = entitled(subject, current);
        const matches = tiers.filter(tier => ruleView(row,[tier]));
        return { resource:key, subject, checked_at:new Date(current).toISOString(), allowed:matches.length > 0,
          reason: !row.active ? "resource_disabled" : !tiers.length ? "no_current_grant" :
            matches.length ? "qualifying_grant" : "tier_mismatch",
          qualifying_tiers:matches.map(tier=>tier.key),
          current_grants_until:matches.length ? new Date(Math.max(...matches.map(tier=>tier.until_ms))).toISOString() : null };
      },false);
    },
    inspectResource(actor, key) {
      manage(actor);
      const row = getResource.get(key);
      check(row, 404, "Membership resource was not found.");
      return { ...row, rule: JSON.parse(row.rule), active: row.active === 1 };
    },
    manageResources(actor, offset, { active = null, mode = null, tier = null, maximum_rank: maximumRank = null, q = null } = {}) {
      manage(actor);
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000, 400, "Invalid resource offset.");
      check((active === null || typeof active === "boolean") && (mode === null || ["minimum_rank", "tiers"].includes(mode)) &&
        (tier === null || validKey(tier)) && (maximumRank === null || Number.isSafeInteger(maximumRank) && maximumRank >= 0 && maximumRank <= 1000) &&
        (q === null || typeof q === "string" && q.length <= 100 && q.trim() && !/[\u0000-\u001f\u007f]/u.test(q)),
        400, "Invalid resource filters.");
      const query = q === null ? null : searchKey(q.trim());
      const rows = db.prepare(`SELECT key,title,summary,rule,active,version,updated_at FROM resources
        WHERE (? IS NULL OR active=?) AND (? IS NULL OR json_extract(rule,'$.mode')=?)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM json_each(resources.rule,'$.keys') WHERE value=?))
          AND (? IS NULL OR json_extract(rule,'$.rank')<=?)
          AND (? IS NULL OR instr(search_key(title),?)>0) ORDER BY key LIMIT 101 OFFSET ?`)
        .all(active === null ? null : Number(active), active === null ? null : Number(active), mode, mode, tier, tier, maximumRank, maximumRank, query, query, offset);
      return { resources: rows.slice(0, 100).map(row => ({ ...row, rule: JSON.parse(row.rule), active: row.active === 1 })),
        next_offset: rows.length === 101 && offset + 100 <= 1000 ? offset + 100 : null,
        ...(rows.length === 101 && offset + 100 > 1000 && { truncated: true }) };
    },
    audit(actor, offset) {
      manage(actor);
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 10_000, 400, "Invalid audit offset.");
      return db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100 OFFSET ?").all(offset);
    },
    stats() {
      const current = now();
      const manual = db.prepare(`SELECT count(*) AS n FROM grants g JOIN tiers t ON t.key=g.tier
        WHERE g.starts_at<=? AND g.expires_at>? AND g.revoked_at IS NULL AND t.active=1`).get(current, current).n;
      const subscriptions = db.prepare(`SELECT count(*) AS n FROM subscription_grants s JOIN tiers t ON t.key=s.tier
        WHERE s.active_until>? AND t.active=1 AND t.key IN (SELECT value FROM json_each(?))`).get(current, sourceTierJson).n;
      return { active_grants: manual + subscriptions,
        private_resources: db.prepare("SELECT count(*) AS n FROM resources WHERE active=1").get().n };
    },
    close() { db.close(); },
  };
}
