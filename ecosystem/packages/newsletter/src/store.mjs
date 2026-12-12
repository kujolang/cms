import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseIsoInstant } from "./iso-instant.mjs";

const day = 86_400_000;
const cooldown = 15 * 60_000;
const uuid = /^[a-f0-9-]{36}$/u;
const segmentKey = /^[a-z][a-z0-9_-]{0,47}$/u;
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;
const textLimit = 16 * 1024;

export class NewsletterError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function check(condition, status, message) {
  if (!condition) throw new NewsletterError(status, message);
}

function safeEmail(value) {
  check(typeof value === "string" && value.length <= 254 && emailPattern.test(value), 400, "Enter a supported email address.");
  return value.toLowerCase();
}

export function createNewsletterStore({ databasePath, secret, segments, publicOrigin, send, now = Date.now }) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Set NEWSLETTER_LINK_SECRET to at least 32 characters.");
  if (!Array.isArray(segments) || !segments.length || segments.length > 30 || !segments.every((segment) => segmentKey.test(segment) && segment !== "all")) {
    throw new Error("Configure 1 to 30 distinct segment slugs, excluding all.");
  }
  const enabledSegments = new Set(segments);
  if (enabledSegments.size !== segments.length) throw new Error("Segment slugs must be distinct.");
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS subscribers (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, segment TEXT NOT NULL, state TEXT NOT NULL, generation TEXT NOT NULL,
      consent_version TEXT NOT NULL, requested_at INTEGER NOT NULL, confirmed_at INTEGER, unsubscribed_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS campaigns (
      id TEXT PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL, segment TEXT NOT NULL,
      state TEXT NOT NULL, run_at INTEGER, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, subscriber_id TEXT NOT NULL REFERENCES subscribers(id), generation TEXT NOT NULL,
      campaign_id TEXT REFERENCES campaigns(id), state TEXT NOT NULL, due INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, first_attempt INTEGER, lease TEXT, lease_until INTEGER,
      provider_id TEXT, failure TEXT, UNIQUE(campaign_id,subscriber_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS outbox_due ON outbox(state, due);
    CREATE INDEX IF NOT EXISTS outbox_provider ON outbox(provider_id) WHERE provider_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS resend_outcomes (
      job_id TEXT PRIMARY KEY REFERENCES outbox(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('delivered','bounced')), occurred_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS forms_signups (id TEXT PRIMARY KEY, accepted_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS forms_signups_age ON forms_signups(accepted_at);
  `);
  const byId = db.prepare("SELECT * FROM subscribers WHERE id=?");
  const byEmail = db.prepare("SELECT * FROM subscribers WHERE email=?");
  const campaignList = db.prepare(`SELECT id,subject,segment,state,run_at,created_at FROM campaigns
    WHERE (? IS NULL OR segment=?) AND (? IS NULL OR state=?) AND (? IS NULL OR created_at>=?)
    ORDER BY created_at DESC,id DESC LIMIT 26 OFFSET ?`);
  const campaign = db.prepare("SELECT * FROM campaigns WHERE id=?");
  const enabledSegmentJson = JSON.stringify([...enabledSegments]);
  const audienceFilter = "FROM subscribers WHERE state='active' AND (?='all' OR segment=?) AND segment IN (SELECT value FROM json_each(?))";
  const campaignAudience = db.prepare(`SELECT id,generation ${audienceFilter} ORDER BY id`);
  const audienceCount = db.prepare(`SELECT count(*) AS total ${audienceFilter}`);
  const newJob = db.prepare("INSERT INTO outbox(id,kind,subscriber_id,generation,campaign_id,state,due) VALUES(?,?,?,?,?,'pending',?)");
  const acceptedMail = db.prepare(`
    SELECT o.id,o.first_attempt,s.email FROM outbox o JOIN subscribers s ON s.id=o.subscriber_id
    WHERE o.provider_id=? AND o.state='accepted' AND o.kind='campaign' LIMIT 2`);
  const uncommittedMail = db.prepare(`
    SELECT 1 FROM outbox o JOIN subscribers s ON s.id=o.subscriber_id WHERE s.email=? AND o.kind='campaign'
    AND o.state IN ('sending','pending') AND o.first_attempt>=? AND o.first_attempt<=? LIMIT 1`);
  const recordResend = db.prepare(`
    INSERT INTO resend_outcomes VALUES (?,?,?)
    ON CONFLICT(job_id) DO UPDATE SET status=excluded.status,occurred_at=excluded.occurred_at
    WHERE excluded.occurred_at > resend_outcomes.occurred_at OR
      (excluded.occurred_at = resend_outcomes.occurred_at AND excluded.status='bounced' AND resend_outcomes.status='delivered')`);
  let busy = false;

  function transaction(operation) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  function linkToken(subscriber, purpose) {
    const signature = createHmac("sha256", secret).update(purpose + ":" + subscriber.id + ":" + subscriber.generation).digest("base64url");
    return subscriber.id + "." + signature;
  }

  function identify(raw, purpose) {
    check(typeof raw === "string" && raw.length === 80, 400, "This link is invalid or has expired.");
    const [id] = raw.split(".");
    check(uuid.test(id), 400, "This link is invalid or has expired.");
    const row = byId.get(id);
    const supplied = Buffer.from(raw);
    const expected = Buffer.from(row ? linkToken(row, purpose) : "-".repeat(80));
    check(supplied.length === expected.length && timingSafeEqual(supplied, expected) && row, 400, "This link is invalid or has expired.");
    return row;
  }

  function makeLink(subscriber, purpose) {
    return publicOrigin + "/" + purpose + "?" + new URLSearchParams({ token: linkToken(subscriber, purpose) });
  }

  function nextJob() {
    return transaction(() => {
      const current = now();
      const cutoff = current - 20 * 60 * 60_000;
      db.prepare(`UPDATE outbox SET state='failed', failure='attempt_window_expired', lease=NULL, lease_until=NULL
        WHERE (state='pending' AND first_attempt<=?) OR
          (state='sending' AND lease_until<=? AND (first_attempt<=? OR attempts>=3))`)
        .run(cutoff, current, cutoff);
      const row = db.prepare(`SELECT * FROM outbox WHERE due<=? AND
        (state='pending' OR (state='sending' AND lease_until<=?)) ORDER BY due,id LIMIT 1`).get(current, current);
      if (!row) return null;
      const lease = randomUUID();
      db.prepare(`UPDATE outbox SET state='sending', attempts=attempts+1, first_attempt=COALESCE(first_attempt,?),
        lease=?, lease_until=? WHERE id=?`).run(current, lease, current + 60_000, row.id);
      return { ...row, lease, attempts: row.attempts + 1 };
    });
  }

  async function process(job) {
    const subscriber = byId.get(job.subscriber_id);
    const item = job.campaign_id ? campaign.get(job.campaign_id) : null;
    const confirming = job.kind === "confirm";
    const eligible = subscriber?.generation === job.generation && enabledSegments.has(subscriber.segment) && (confirming
      ? subscriber.state === "pending" && now() - subscriber.requested_at < day
      : subscriber.state === "active" && item?.state === "scheduled" &&
        (item.segment === "all" || item.segment === subscriber.segment));
    function finish(state, providerId = null, failure = null, due = job.due) {
      db.prepare("UPDATE outbox SET state=?,provider_id=?,failure=?,due=?,lease=NULL,lease_until=NULL WHERE id=? AND lease=?")
        .run(state, providerId, failure, due, job.id, job.lease);
    }
    if (!eligible) return finish("skipped");
    const subject = confirming ? "Confirm your newsletter subscription" : item.subject;
    const link = makeLink(subscriber, confirming ? "confirm" : "unsubscribe");
    const text = confirming ? "Confirm your subscription using the link below. This request expires in 24 hours.\n\n" + link
      : item.body + "\n\nUnsubscribe: " + link;
    let providerId;
    try {
      const receipt = await send({ id: job.id, to: subscriber.email, subject, text,
        ...(confirming ? {} : { unsubscribe: link }) });
      providerId = typeof receipt === "string" ? receipt : receipt?.id;
      if (typeof providerId !== "string" || !/^[a-z0-9_-]{1,128}$/iu.test(providerId)) {
        throw new Error("Delivery provider returned an invalid receipt.");
      }
    } catch (error) {
      if (error?.retryable !== false && job.attempts < 3) finish("pending", null, "provider_retry", now() + 60_000 * job.attempts);
      else finish("failed", null, "provider_failure");
      return;
    }
    finish("accepted", providerId);
  }

  function requestConfirmation({ email, segment, consent, consentVersion }) {
    const normalized = safeEmail(email);
    check(enabledSegments.has(segment) && consent === true, 400, "Select a list and provide consent.");
    const existing = byEmail.get(normalized);
    const current = now();
    if (existing?.state === "active" || (existing?.state === "pending" && current - existing.requested_at < cooldown)) {
      return { pending: true };
    }
    check(existing || db.prepare("SELECT count(*) AS total FROM subscribers").get().total < 5000, 429, "The list has reached its capacity.");
    const subscriberId = existing?.id ?? randomUUID();
    const generation = randomUUID();
    db.prepare(`INSERT INTO subscribers VALUES(?,?,?,'pending',?,?,?,NULL,NULL)
      ON CONFLICT(id) DO UPDATE SET segment=excluded.segment,state='pending',generation=excluded.generation,
      consent_version=excluded.consent_version,requested_at=excluded.requested_at,confirmed_at=NULL,unsubscribed_at=NULL`)
      .run(subscriberId, normalized, segment, generation, consentVersion, current);
    newJob.run(randomUUID(), "confirm", subscriberId, generation, null, current);
    return { pending: true };
  }

  return {
    recordOutcome({ emailId, recipient, status, at }) {
      return transaction(() => {
        const normalized = safeEmail(recipient);
        const matched = acceptedMail.all(emailId);
        if (matched.length !== 1) {
          if (matched.length === 0 && uncommittedMail.get(normalized, now() - 20 * 60 * 60_000, at + 300_000)) {
            throw new NewsletterError(503, "Delivery receipt is not ready. Retry this webhook.");
          }
          return;
        }
        const job = matched[0];
        if (job.email !== normalized || job.first_attempt === null || at < job.first_attempt - 300_000) return;
        recordResend.run(job.id, status, at);
      });
    },
    subscribe(input) { return transaction(() => requestConfirmation(input)); },
    subscribeForm(id, input) {
      return transaction(() => {
        db.prepare("DELETE FROM forms_signups WHERE accepted_at<?").run(now() - 7 * day);
        const recorded = db.prepare("INSERT OR IGNORE INTO forms_signups VALUES(?,?)").run(id, now());
        if (!recorded.changes) return { accepted: true, reused: true };
        requestConfirmation(input);
        return { accepted: true, reused: false };
      });
    },
    confirm(token) {
      return transaction(() => {
        const row = identify(token, "confirm");
        check(row.state !== "unsubscribed" && (row.state === "active" || now() - row.requested_at < day), 400, "This link is invalid or has expired.");
        if (row.state === "pending") {
          check(enabledSegments.has(row.segment), 400, "This link is invalid or has expired.");
          db.prepare("UPDATE subscribers SET state='active',confirmed_at=? WHERE id=?").run(now(), row.id);
        }
        return { subscribed: true };
      });
    },
    unsubscribe(token) {
      return transaction(() => {
        const row = identify(token, "unsubscribe");
        if (row.state !== "unsubscribed") db.prepare("UPDATE subscribers SET state='unsubscribed',unsubscribed_at=? WHERE id=?").run(now(), row.id);
        return { unsubscribed: true };
      });
    },
    create({ subject, body, segment }) {
      check(typeof subject === "string" && subject.trim().length >= 2 && subject.length <= 160 && !/[\r\n\u0000]/u.test(subject) &&
        typeof body === "string" && body.trim().length > 0 && body.length <= textLimit && !/\u0000/u.test(body) &&
        (segment === "all" || enabledSegments.has(segment)), 400, "Provide a subject, message and supported segment.");
      const id = randomUUID();
      db.prepare("INSERT INTO campaigns VALUES(?,?,?,?,'draft',NULL,?)").run(id, subject.trim(), body, segment, now());
      return campaign.get(id);
    },
    campaigns({ segment = null, state = null, since = null, offset = 0 } = {}) {
      check(segment === null || segment === "all" || enabledSegments.has(segment), 400, "Unknown segment.");
      check(state === null || ["draft", "scheduled", "completed"].includes(state), 400, "Unknown campaign state.");
      check(since === null || Number.isSafeInteger(since) && since >= 0, 400, "Invalid campaign start.");
      check(Number.isSafeInteger(offset) && offset >= 0, 400, "Invalid campaign offset.");
      const rows = campaignList.all(segment, segment, state, state, since, since, offset);
      return { items: rows.slice(0, 25), next_offset: rows.length === 26 ? offset + 25 : null };
    },
    preview(id) {
      const item = campaign.get(id);
      check(item, 404, "Campaign was not found.");
      check(item.state === "draft", 409, "An unscheduled campaign draft is required.");
      return { id, subject: item.subject, body: item.body, segment: item.segment,
        eligible: audienceCount.get(item.segment, item.segment, enabledSegmentJson).total };
    },
    schedule(id, at) {
      check(uuid.test(id) && typeof at === "string", 400, "Campaign ID and schedule time are required.");
      const planned = parseIsoInstant(at);
      check(Number.isFinite(planned) && planned >= now() - 1000 && planned <= now() + 365 * day, 400, "Use an ISO timestamp with a time zone within the next year.");
      return transaction(() => {
        const item = campaign.get(id);
        check(item?.state === "draft", 409, "An unscheduled campaign draft is required.");
        const audience = campaignAudience.all(item.segment, item.segment, enabledSegmentJson);
        check(audience.length > 0, 409, "The segment has no confirmed subscribers.");
        db.prepare("UPDATE campaigns SET state='scheduled',run_at=? WHERE id=?").run(planned, id);
        for (const row of audience) newJob.run(randomUUID(), "campaign", row.id, row.generation, id, planned);
        return { id, queued: audience.length, run_at: planned };
      });
    },
    report(id) {
      const item = campaign.get(id);
      check(item, 404, "Campaign was not found.");
      const counts = db.prepare("SELECT state,count(*) AS total FROM outbox WHERE campaign_id=? GROUP BY state").all(id);
      const outcomes = db.prepare(`SELECT r.status,count(*) AS total FROM resend_outcomes r
        JOIN outbox o ON o.id=r.job_id WHERE o.campaign_id=? GROUP BY r.status`).all(id);
      return { id, segment: item.segment, state: item.state, run_at: item.run_at,
        deliveries: Object.fromEntries(counts.map((row) => [row.state, row.total])),
        provider_outcomes: { delivered: 0, bounced: 0, ...Object.fromEntries(outcomes.map(row => [row.status, row.total])) } };
    },
    subscribers(segment, offset = 0) {
      check(segment === "all" || enabledSegments.has(segment), 400, "Unknown segment.");
      check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 5000, 400, "Invalid offset.");
      return db.prepare(`SELECT id,email,segment,state,consent_version,requested_at,confirmed_at,unsubscribed_at FROM subscribers
        WHERE (?='all' OR segment=?) ORDER BY id LIMIT 100 OFFSET ?`).all(segment, segment, offset);
    },
    stats() {
      return { active: db.prepare("SELECT count(*) AS total FROM subscribers WHERE state='active'").get().total,
        queued: db.prepare("SELECT count(*) AS total FROM outbox WHERE state IN ('pending','sending')").get().total };
    },
    async work() {
      if (busy) return { processed: 0 };
      busy = true;
      try {
        let processed = 0;
        for (; processed < 10; processed += 1) {
          const job = nextJob();
          if (!job) break;
          await process(job);
        }
        db.prepare(`UPDATE campaigns SET state='completed' WHERE state='scheduled' AND
          NOT EXISTS(SELECT 1 FROM outbox WHERE campaign_id=campaigns.id AND state IN ('pending','sending'))`).run();
        return { processed };
      } finally { busy = false; }
    },
    close() { db.close(); },
  };
}
