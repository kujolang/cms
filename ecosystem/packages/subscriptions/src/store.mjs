import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SubscriptionError } from "./contracts.mjs";

export const terminal = new Set(["canceled", "incomplete_expired", "checkout_expired"]);

export function subscriptionStore(databasePath) {
  const file = resolve(databasePath);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { closeSync(openSync(file, "ax", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077) throw new Error("Use a private SQLite file.");
  const db = new DatabaseSync(file);
  if (db.prepare("PRAGMA user_version").get().user_version > 2) {
    db.close();
    throw new Error("Subscription data requires a newer runtime.");
  }
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY, subject INTEGER NOT NULL, plan TEXT NOT NULL, initial_plan TEXT NOT NULL,
      created_at INTEGER NOT NULL, session_id TEXT UNIQUE, checkout_url TEXT, provider_id TEXT UNIQUE,
      provider_state TEXT NOT NULL DEFAULT 'pending', canceling INTEGER NOT NULL DEFAULT 0,
      paid_tier TEXT, active_until INTEGER, revision INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS unique_open_subject ON subscriptions(subject)
      WHERE provider_state NOT IN ('canceled','incomplete_expired','checkout_expired');
    CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES subscriptions(id));
    CREATE TABLE IF NOT EXISTS mutations (
      request_id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
      operation TEXT NOT NULL, target TEXT NOT NULL, created_at INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS unfinished_mutation ON mutations(subscription_id) WHERE complete = 0;
    CREATE TABLE IF NOT EXISTS enrollment_generations (
      anchor TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
      subscription_id TEXT UNIQUE NOT NULL REFERENCES subscriptions(id), PRIMARY KEY(anchor,generation)
    );
    PRAGMA user_version=2;
    COMMIT;
  `);
  const rows = Object.fromEntries(Object.entries({
    get: "SELECT * FROM subscriptions WHERE id=?",
    provider: "SELECT * FROM subscriptions WHERE provider_id=?",
    openFor: "SELECT id FROM subscriptions WHERE subject=? AND provider_state NOT IN ('canceled','incomplete_expired','checkout_expired')",
    insert: "INSERT INTO subscriptions(id,subject,plan,initial_plan,created_at) VALUES(?,?,?,?,?)",
    enrollment: `SELECT s.*,e.generation FROM enrollment_generations e JOIN subscriptions s ON s.id=e.subscription_id
      WHERE e.anchor=? ORDER BY e.generation DESC LIMIT 1`,
    enrolledSubscription: "SELECT 1 FROM enrollment_generations WHERE subscription_id=?",
    addGeneration: "INSERT INTO enrollment_generations VALUES(?,?,?)",
    checkout: "UPDATE subscriptions SET session_id=?,checkout_url=?,provider_state=? WHERE id=?",
    state: "UPDATE subscriptions SET provider_id=?,provider_state=?,canceling=?,plan=?,paid_tier=?,active_until=?,revision=?,checkout_url=NULL WHERE id=?",
    event: "SELECT subscription_id FROM stripe_events WHERE id=?",
    remember: "INSERT INTO stripe_events VALUES(?,?)",
    delivered: "UPDATE subscriptions SET delivered=? WHERE id=? AND revision=? AND delivered<?",
    operation: "SELECT * FROM mutations WHERE request_id=?",
    unfinished: "SELECT request_id FROM mutations WHERE subscription_id=? AND complete=0",
    reserve: "INSERT INTO mutations(request_id,subscription_id,operation,target,created_at) VALUES(?,?,?,?,?)",
    finish: "UPDATE mutations SET complete=1 WHERE request_id=?",
    summary: `SELECT COUNT(*) AS subscriptions,
      COALESCE(SUM(provider_state='active'),0) AS active,
      COALESCE(SUM(provider_state='past_due'),0) AS past_due,
      COALESCE(SUM(revision>delivered),0) AS pending_delivery FROM subscriptions`,
    pendingDelivery: `SELECT id,plan,provider_state,paid_tier,active_until,revision FROM subscriptions
      WHERE revision>delivered AND (? IS NULL OR plan=?) AND (? IS NULL OR provider_state=?)
        AND (? IS NULL OR (active_until IS NULL)=?) AND (? IS NULL OR active_until<?)
      ORDER BY CASE WHEN ? THEN active_until IS NULL END, CASE WHEN ? THEN active_until END, created_at,id LIMIT 26 OFFSET ?`,
  }).map(([key, query]) => [key, db.prepare(query)]));
  function transaction(run) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = run();
      db.exec("COMMIT");
      return out;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function enrollment(anchor) {
    const row = rows.enrollment.get(anchor);
    if (row) return row;
    const legacy = rows.enrolledSubscription.get(anchor) ? undefined : rows.get.get(anchor);
    return legacy && { ...legacy, generation: 1 };
  }
  return {
    get: (id) => rows.get.get(id),
    byProvider: (id) => rows.provider.get(id),
    summary: () => rows.summary.get(),
    pendingDelivery: ({ offset, plan, state, revocation, before, byExpiry }) =>
      rows.pendingDelivery.all(plan, plan, state, state, revocation, revocation, before, before, Number(byExpiry), Number(byExpiry), offset),
    close: () => db.close(),
    event: (id) => rows.event.get(id),
    enrollment,
    delivered: (id, revision) => rows.delivered.run(revision, id, revision, revision),
    attempt(data, now) {
      return transaction(() => {
        const prior = rows.get.get(data.request_id);
        if (prior) {
          if (prior.subject !== data.subject || prior.initial_plan !== data.plan) throw new SubscriptionError("Checkout reference already used.", 409);
          return prior;
        }
        if (rows.openFor.get(data.subject)) throw new SubscriptionError("The member already has a subscription or open checkout.", 409);
        rows.insert.run(data.request_id, data.subject, data.plan, data.plan, now);
        return rows.get.get(data.request_id);
      });
    },
    attemptEnrollment(anchor, { subject, plan, generation }, now) {
      return transaction(() => {
        const current = enrollment(anchor);
        if (current && (current.subject !== subject || current.initial_plan !== plan)) {
          throw new SubscriptionError("Enrollment reference already used.", 409);
        }
        if (current?.generation === generation) return current;
        if (!current && rows.get.get(anchor)) throw new SubscriptionError("Enrollment reference already used.", 409);
        if (generation !== (current?.generation ?? 0) + 1 ||
            current && (!terminal.has(current.provider_state) || current.revision !== current.delivered)) {
          throw new SubscriptionError("The current enrollment must finish before a new checkout.", 409);
        }
        if (rows.openFor.get(subject)) throw new SubscriptionError("The member already has a subscription or open checkout.", 409);
        if (current && !rows.enrollment.get(anchor)) rows.addGeneration.run(anchor, 1, current.id);
        const id = generation === 1 ? anchor : randomUUID();
        rows.insert.run(id, subject, plan, plan, now);
        rows.addGeneration.run(anchor, generation, id);
        return enrollment(anchor);
      });
    },
    saveCheckout(id, session) {
      return transaction(() => {
        const record = rows.get.get(id);
        if (record.session_id && record.session_id !== session.id) throw new SubscriptionError("Checkout identity changed.", 409);
        if (!record.provider_id && !terminal.has(record.provider_state)) {
          rows.checkout.run(session.id, session.url, session.status === "expired" ? "checkout_expired" : "pending", id);
        }
        return rows.get.get(id);
      });
    },
    observe(id, snapshot, paid, eventId) {
      return transaction(() => {
        const prior = rows.get.get(id);
        if (prior.provider_id && prior.provider_id !== snapshot.id) throw new SubscriptionError("Provider subscription identity changed.", 409);
        if (eventId) {
          const handled = rows.event.get(eventId);
          if (handled && handled.subscription_id !== id) throw new SubscriptionError("Conflicting signed event reference.", 409);
          if (handled) return prior;
          rows.remember.run(eventId, id);
        }
        if (terminal.has(prior.provider_state)) return prior;
        let tier = prior.paid_tier;
        let end = prior.active_until;
        if (["canceled", "incomplete_expired"].includes(snapshot.state)) end = null;
        else if (paid && (end === null || snapshot.end * 1000 > end)) {
          tier = snapshot.plan.tier;
          end = snapshot.end * 1000;
        }
        const revision = prior.revision + Number(tier !== prior.paid_tier || end !== prior.active_until);
        rows.state.run(snapshot.id, snapshot.state, Number(snapshot.canceling), snapshot.plan.key, tier, end, revision, id);
        return rows.get.get(id);
      });
    },
    reserve(id, requestId, operation, target, now) {
      return transaction(() => {
        const existing = rows.operation.get(requestId);
        if (existing) {
          if (existing.subscription_id !== id || existing.operation !== operation || existing.target !== target) {
            throw new SubscriptionError("Request reference already used.", 409);
          }
          return existing;
        }
        if (rows.unfinished.get(id)) throw new SubscriptionError("Reconcile or retry the previous subscription change.", 409);
        rows.reserve.run(requestId, id, operation, target, now);
        return rows.operation.get(requestId);
      });
    },
    finish: (requestId) => rows.finish.run(requestId),
  };
}
