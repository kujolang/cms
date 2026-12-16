import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class EventsError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (condition, status, message) => { if (!condition) throw new EventsError(status, message); };
const key = /^[a-z][a-z0-9_-]{0,63}$/u;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const manager = (actor) => actor.permissions?.some((value) => ["*", "events.*", "events.manage"].includes(value));
const id = (value) => Number.isSafeInteger(value) && value > 0;
const orderId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const currencyCode = /^[A-Z]{3}$/u;
const receiptId = /^[A-Za-z0-9_-]{6,160}$/u;
const price = value => Number.isSafeInteger(value) && value > 0 && value <= 99_999_999;
const holdMilliseconds = 30 * 60_000;
export const validSlug = (value) => typeof value === "string" && key.test(value);
const date = (value) => {
  check(typeof value === "string" && timestamp.test(value), 422, "Use an explicit ISO-8601 time zone.");
  const time = Date.parse(value);
  const calendar = new Date(value.slice(0, 10) + "T00:00:00.000Z");
  check(Number.isFinite(time) && Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 10) === value.slice(0, 10),
    422, "Use a valid calendar instant.");
  return new Date(time).toISOString();
};
function text(value, limit, optional = false) {
  check(typeof value === "string" && value.length <= limit && (optional || value.trim().length) && !/\u0000/u.test(value),
    422, "Invalid event text field.");
  return value.trim();
}
function list(values, bound) {
  check(Array.isArray(values) && values.length <= bound, 422, "Event collections exceed their supported bounds.");
  return values;
}

export function publicEvent(row) {
  check(row?.status === "published" && row.content_type_key === "event" && id(row.id) && validSlug(row.slug),
    404, "Published event was not found.");
  check(typeof row.meta_json === "string" && row.meta_json.length <= 65_536, 422, "Invalid event metadata.");
  let meta;
  try { meta = JSON.parse(row.meta_json)?.event; } catch { throw new EventsError(422, "Invalid event metadata."); }
  check(meta && typeof meta === "object", 422, "Missing event metadata.");
  const starts_at = date(meta.starts_at);
  const ends_at = date(meta.ends_at);
  check(starts_at < ends_at && Number.isInteger(meta.capacity) && meta.capacity >= 1 && meta.capacity <= 10_000,
    422, "Invalid event duration or capacity.");
  const venue = { name: text(meta.venue?.name, 160), address: text(meta.venue?.address ?? "", 320, true) };
  const speakers = list(meta.speakers ?? [], 30).map((speaker) =>
    ({ id: speaker?.id, name: text(speaker?.name, 160), bio: text(speaker?.bio ?? "", 1000, true) }));
  const speakerIds = new Set(speakers.map((speaker) => speaker.id));
  check(speakerIds.size === speakers.length && [...speakerIds].every(validSlug), 422, "Speaker IDs must be unique slugs.");
  const agenda = list(meta.agenda ?? [], 30).map((item) => {
    const session = { title: text(item?.title, 160), starts_at: date(item?.starts_at), ends_at: date(item?.ends_at), speaker: item?.speaker ?? null };
    check(session.starts_at >= starts_at && session.ends_at <= ends_at && session.starts_at < session.ends_at &&
      (session.speaker === null || speakerIds.has(session.speaker)), 422, "Agenda session falls outside the event or references an unknown speaker.");
    return session;
  }).sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  let ticket_url = null;
  if (meta.ticket_url !== undefined && meta.ticket_url !== "") {
    let link;
    try { link = new URL(text(meta.ticket_url, 2048)); } catch { throw new EventsError(422, "Invalid external ticket URL."); }
    check(link.protocol === "https:" && !link.username && !link.password, 422, "External ticket URLs require HTTPS without credentials.");
    ticket_url = link.href;
  }
  let ticket_price = null;
  if (meta.ticket_price !== undefined) {
    const offer = meta.ticket_price;
    check(!ticket_url && offer && Object.keys(offer).length === 2 && price(offer.amount_minor) &&
      typeof offer.currency === "string" && currencyCode.test(offer.currency), 422, "Invalid native ticket price.");
    ticket_price = { amount_minor: offer.amount_minor, currency: offer.currency };
  }
  return { id: row.id, slug: row.slug, title: text(row.title, 220), description: text(row.excerpt ?? "", 500, true),
    starts_at, ends_at, venue, speakers, agenda, capacity: meta.capacity, ticket_url, ...(ticket_price && { ticket_price }) };
}

export function openEvents({ path, now = Date.now }) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS event_queue (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, schedule TEXT NOT NULL, UNIQUE(event_id,user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS event_queue_expiry ON event_queue(expires_at);
    CREATE INDEX IF NOT EXISTS event_queue_order ON event_queue(event_id,sequence,expires_at);
    CREATE TABLE IF NOT EXISTS registration_schedule (registration_id TEXT PRIMARY KEY, schedule TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY, event_id INTEGER NOT NULL, event_slug TEXT NOT NULL, user_id INTEGER NOT NULL,
      state TEXT NOT NULL, registered_at TEXT NOT NULL, cancelled_at TEXT, attended_at TEXT,
      attendance_by INTEGER, UNIQUE(event_id,user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS active_registrations ON registrations(event_id,state);
    CREATE INDEX IF NOT EXISTS registration_history ON registrations(user_id,registered_at DESC,id);
    CREATE TABLE IF NOT EXISTS ticket_orders (
      id TEXT PRIMARY KEY, event_id INTEGER NOT NULL, event_slug TEXT NOT NULL, user_id INTEGER NOT NULL,
      amount_minor INTEGER NOT NULL, currency TEXT NOT NULL, state TEXT NOT NULL, expires_at INTEGER NOT NULL,
      registration_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ticket_holds ON ticket_orders(event_id,state,expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS ticket_payments_registration ON ticket_orders(registration_id) WHERE state='paid';
    CREATE INDEX IF NOT EXISTS ticket_roster_association ON ticket_orders(registration_id,state);
    CREATE TABLE IF NOT EXISTS registration_ticket_kinds (
      registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
      kind TEXT NOT NULL CHECK(kind IN ('paid','refunded','free'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ticket_payments (receipt TEXT PRIMARY KEY, ticket_id TEXT NOT NULL UNIQUE) STRICT;
    CREATE TABLE IF NOT EXISTS ticket_refunds (
      id TEXT PRIMARY KEY, provider_id TEXT NOT NULL UNIQUE, ticket_id TEXT NOT NULL, amount_minor INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ticket_refund_order ON ticket_refunds(ticket_id);
  `);
  const get = db.prepare("SELECT * FROM registrations WHERE id=?");
  const find = db.prepare("SELECT * FROM registrations WHERE event_id=? AND user_id=?");
  const count = db.prepare("SELECT count(*) AS n FROM registrations WHERE event_id=? AND state='registered'");
  const history = db.prepare("SELECT * FROM registrations WHERE user_id=? ORDER BY registered_at DESC,id LIMIT ? OFFSET ?");
  const holds = db.prepare("SELECT count(*) AS n FROM ticket_orders WHERE event_id=? AND state='held' AND expires_at>?");
  const ticket = db.prepare("SELECT * FROM ticket_orders WHERE id=?");
  const refunds = db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM ticket_refunds WHERE ticket_id=?");
  const stamp = () => new Date(now()).toISOString();
  function tx(operation) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function view(row) {
    const { user_id, attendance_by, ...data } = row;
    return data;
  }
  function available(event) { return Math.max(0, event.capacity - count.get(event.id).n - holds.get(event.id, now()).n); }
  const scheduleHash = event => createHash("sha256").update(JSON.stringify(
    [event.starts_at,event.ends_at,event.venue,event.agenda,event.ticket_url,event.ticket_price])).digest("hex");
  const queued = db.prepare("SELECT * FROM event_queue WHERE event_id=? AND user_id=? AND expires_at>?");
  const leave = db.prepare("DELETE FROM event_queue WHERE event_id=? AND user_id=?");
  const ahead = db.prepare("SELECT count(*) AS n FROM event_queue WHERE event_id=? AND expires_at>? AND sequence<?");
  const remember = db.prepare("INSERT OR REPLACE INTO registration_schedule VALUES(?,?)");
  function position(event, user, current) {
    const item = queued.get(event.id,user,current);
    return {item, ahead:ahead.get(event.id,current,item?.sequence ?? Number.MAX_SAFE_INTEGER).n};
  }
  function statusFor(actor,event) {
    const current = now();
    const {item,ahead:before} = position(event,actor.id,current);
    const registration = find.get(event.id,actor.id);
    const registered = registration?.state === "registered";
    const prior = registered ? db.prepare("SELECT schedule FROM registration_schedule WHERE registration_id=?").get(registration.id)?.schedule : item?.schedule;
    return {registered, position:item ? before + 1 : null, expires_at:item ? new Date(item.expires_at).toISOString() : null,
      can_register:!registered && !event.ticket_price && !event.ticket_url && Date.parse(event.starts_at)>current && available(event)>before,
      schedule_changed:prior ? prior !== scheduleHash(event) : null, starts_at:event.starts_at, ends_at:event.ends_at, venue:event.venue};
  }
  function ticketView(row) {
    return { order_id: row.id, status: row.state === "held" && row.expires_at <= now() ? "expired" : row.state,
      total_minor: row.amount_minor, currency: row.currency, event_slug: row.event_slug,
      registration_id: row.registration_id, refunded_minor: refunds.get(row.id).total };
  }
  const saveTicketKind = db.prepare(`INSERT INTO registration_ticket_kinds VALUES(?,?)
    ON CONFLICT(registration_id) DO UPDATE SET kind=excluded.kind`);
  function registerFor(eventId, slug, user, prior, kind) {
    const registration = db.prepare(`INSERT INTO registrations VALUES(?,?,?,?,'registered',?,NULL,NULL,NULL)
      ON CONFLICT(event_id,user_id) DO UPDATE SET event_slug=excluded.event_slug,state='registered',
      registered_at=excluded.registered_at,cancelled_at=NULL,attended_at=NULL,attendance_by=NULL RETURNING *`)
      .get(prior?.id ?? randomUUID(), eventId, slug, user, stamp());
    saveTicketKind.run(registration.id, kind);
    return registration;
  }
  function settlement(input) {
    check(typeof input.order_id === "string" && orderId.test(input.order_id) && typeof input.event_id === "string" &&
      receiptId.test(input.event_id) && input.status === "paid" && price(input.amount_minor) &&
      typeof input.currency === "string" && currencyCode.test(input.currency), 400, "Invalid verified payment receipt.");
    const row = ticket.get(input.order_id);
    check(row, 404, "Ticket order was not found.");
    check(row.amount_minor === input.amount_minor && row.currency === input.currency, 409, "Ticket amount or currency mismatch.");
    const earlier = db.prepare("SELECT * FROM ticket_payments WHERE receipt=? OR ticket_id=?").get(input.event_id, row.id);
    if (earlier) check(earlier.ticket_id === row.id && earlier.receipt === input.event_id, 409, "Conflicting ticket payment receipt.");
    return { row, earlier };
  }
  const unexpiredHold = row => row.state === "held" && row.expires_at > now();
  return {
    places(event) {
      if (event.ticket_price || event.ticket_url) return available(event);
      return Math.max(0,available(event)-ahead.get(event.id,now(),Number.MAX_SAFE_INTEGER).n);
    },
    waitlist(actor,event,action="status") {
      check(id(actor.id),403,"Sign in to manage the waitlist.");
      check(["join","leave","status"].includes(action),400,"Invalid waitlist action.");
      return tx(()=>{
        const current=now();
        if(action==="leave") leave.run(event.id,actor.id);
        if(action==="join"){
          db.prepare("DELETE FROM event_queue WHERE sequence IN (SELECT sequence FROM event_queue WHERE expires_at<=? ORDER BY expires_at LIMIT 200)").run(current);
          check(!event.ticket_url && !event.ticket_price && Date.parse(event.starts_at)>current,409,"Only upcoming free events support the waitlist.");
          check(find.get(event.id,actor.id)?.state!=="registered",409,"You already have a place.");
          const queue=position(event,actor.id,current);
          if(!queue.item){
            check(available(event)<=queue.ahead,409,"A place is available. Register directly.");
            check(queue.ahead<10000,409,"The waitlist is full.");
            leave.run(event.id,actor.id);
            db.prepare("INSERT INTO event_queue(event_id,user_id,expires_at,schedule) VALUES(?,?,?,?)")
              .run(event.id,actor.id,Math.min(current+86400000,Date.parse(event.starts_at)),scheduleHash(event));
          }
        }
        return statusFor(actor,event);
      });
    },
    register(actor, event) {
      check(id(actor.id), 403, "A CMS user must register.");
      return tx(() => {
        const prior = find.get(event.id, actor.id);
        if (prior?.state === "registered") return { ...view(prior), reused: true };
        check(!event.ticket_url, 409, "This event uses external ticket registration.");
        check(!event.ticket_price, 409, "This event requires verified checkout.");
        check(Date.parse(event.starts_at) > now(), 409, "Registration is closed.");
        check(available(event) > position(event,actor.id,now()).ahead, 409, "The event is at capacity or places are reserved for the waitlist.");
        const row = registerFor(event.id, event.slug, actor.id, prior, "free");
        leave.run(event.id,actor.id);
        remember.run(row.id,scheduleHash(event));
        return { ...view(row), reused: false };
      });
    },
    reserve(actor, event, requestId) {
      check(id(actor.id) && typeof requestId === "string" && orderId.test(requestId), 400, "Use a valid ticket request ID.");
      return tx(() => {
        const previous = ticket.get(requestId);
        if (previous) {
          check(previous.event_id === event.id && previous.user_id === actor.id, 404, "Ticket order was not found.");
          return ticketView(previous);
        }
        check(event.ticket_price && !event.ticket_url && Date.parse(event.starts_at) > now(), 409, "Paid tickets are unavailable.");
        check(find.get(event.id, actor.id)?.state !== "registered", 409, "You are already registered.");
        check(!db.prepare("SELECT 1 FROM ticket_orders WHERE event_id=? AND user_id=? AND state='held' AND expires_at>?")
          .get(event.id, actor.id, now()), 409, "Retry your existing ticket checkout.");
        check(available(event) > 0, 409, "The event is at capacity.");
        const { amount_minor, currency } = event.ticket_price;
        const expires = Math.min(Date.parse(event.starts_at), now() + holdMilliseconds);
        return ticketView(db.prepare("INSERT INTO ticket_orders VALUES(?,?,?,?,?,?,'held',?,NULL) RETURNING *")
          .get(requestId, event.id, event.slug, actor.id, amount_minor, currency, expires));
      });
    },
    ticket(order, actor) {
      const found = ticket.get(order);
      check(found && (!actor || found.user_id === actor.id), 404, "Ticket order was not found.");
      return ticketView(found);
    },
    settlementEvent(input) {
      const { row, earlier } = settlement(input);
      return !earlier && unexpiredHold(row) ? row.event_id : null;
    },
    payment(input, event) {
      return tx(() => {
        const { row, earlier } = settlement(input);
        if (earlier) return { order_id: row.id, status: row.registration_id ? "paid" : "payment_review" };
        const prior = find.get(row.event_id, row.user_id);
        const canHonor = unexpiredHold(row) && event?.id === row.event_id && event.ticket_price &&
          Date.parse(event.starts_at) > now() && count.get(row.event_id).n < event.capacity && prior?.state !== "registered";
        const registration = canHonor ? registerFor(row.event_id, event.slug, row.user_id, prior, "paid") : null;
        const status = registration ? "paid" : "payment_review";
        db.prepare("UPDATE ticket_orders SET state=?,registration_id=? WHERE id=?").run(status, registration?.id ?? null, row.id);
        db.prepare("INSERT INTO ticket_payments VALUES(?,?)").run(input.event_id, row.id);
        return { order_id: row.id, status };
      });
    },
    refund(input) {
      check(typeof input.order_id === "string" && orderId.test(input.order_id) && typeof input.refund_id === "string" &&
        orderId.test(input.refund_id) && typeof input.provider_refund_id === "string" && /^re_[A-Za-z0-9_]{6,160}$/u.test(input.provider_refund_id) &&
        input.status === "succeeded" && price(input.amount_minor) && currencyCode.test(input.currency ?? ""), 400, "Invalid verified refund receipt.");
      return tx(() => {
        const row = ticket.get(input.order_id);
        check(row, 404, "Ticket order was not found.");
        check(row.currency === input.currency && ["paid", "payment_review", "refunded"].includes(row.state), 409, "Ticket refund cannot be applied.");
        const existing = db.prepare("SELECT * FROM ticket_refunds WHERE id=? OR provider_id=?").get(input.refund_id, input.provider_refund_id);
        if (existing) check(existing.id === input.refund_id && existing.provider_id === input.provider_refund_id &&
          existing.ticket_id === row.id && existing.amount_minor === input.amount_minor, 409, "Conflicting ticket refund receipt.");
        else {
          const total = refunds.get(row.id).total + input.amount_minor;
          check(total <= row.amount_minor, 409, "Ticket refunds exceed the settled amount.");
          db.prepare("INSERT INTO ticket_refunds VALUES(?,?,?,?)").run(input.refund_id, input.provider_refund_id, row.id, input.amount_minor);
          if (total === row.amount_minor) {
            db.prepare("UPDATE ticket_orders SET state='refunded' WHERE id=?").run(row.id);
            if (row.registration_id) {
              db.prepare("UPDATE registrations SET state='cancelled',cancelled_at=? WHERE id=?").run(stamp(), row.registration_id);
              saveTicketKind.run(row.registration_id, "refunded");
            }
          }
        }
        return { order_id: row.id, refund_id: input.refund_id, currency: row.currency,
          total_minor: row.amount_minor, refunded_minor: refunds.get(row.id).total };
      });
    },
    mine(actor) {
      return history.all(actor.id, 100, 0).map(view);
    },
    registrationHistory(actor, { limit = 100, offset = 0 } = {}) {
      check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 &&
        Number.isSafeInteger(offset) && offset >= 0 && offset <= 50_000, 400, "Invalid registration history page.");
      const rows = history.all(actor.id, limit + 1, offset);
      return {
        registrations: rows.slice(0, limit).map(view),
        next_offset: rows.length > limit && offset + limit <= 50_000 ? offset + limit : null,
        ...(rows.length > limit && offset + limit > 50_000 && { truncated: true }),
      };
    },
    cancel(actor, reservationId) {
      return tx(() => {
        const prior = get.get(reservationId);
        check(prior && (prior.user_id === actor.id || manager(actor)), 404, "Registration was not found.");
        if (prior.state === "cancelled") return view(prior);
        check(!db.prepare("SELECT 1 FROM ticket_orders WHERE registration_id=? AND state='paid'").get(reservationId),
          409, "Paid tickets require an authorized refund to cancel.");
        check(!prior.attended_at, 409, "An attended registration cannot be cancelled.");
        db.prepare("UPDATE registrations SET state='cancelled',cancelled_at=? WHERE id=?").run(stamp(), reservationId);
        return view(get.get(reservationId));
      });
    },
    attendance(actor, registrationId, present) {
      check(manager(actor), 403, "Events manager permission is required.");
      check(typeof present === "boolean", 400, "Attendance must be a boolean.");
      return tx(() => {
        const row = get.get(registrationId);
        check(row?.state === "registered", 404, "Active registration was not found.");
        db.prepare("UPDATE registrations SET attended_at=?,attendance_by=? WHERE id=?")
          .run(present ? (row.attended_at ?? stamp()) : null, present && row.attended_at ? row.attendance_by : actor.id, registrationId);
        return view(get.get(registrationId));
      });
    },
    roster(actor, eventId, offset, attendance = "") {
      return this.rosterPage(actor, eventId, { offset, attendance }).registrations;
    },
    rosterPage(actor, eventId, { offset = 0, attendance = "", from = null, until = null, tickets = null,
      view = "details", limit = 100, summary = false } = {}) {
      check(manager(actor), 403, "Events manager permission is required.");
      check(id(eventId) && Number.isSafeInteger(offset) && offset >= 0 && offset <= 50_000, 400, "Invalid roster filters.");
      const validTime = value => value === null || (Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000);
      check(["", "checked-in", "awaiting", "cancelled"].includes(attendance) && validTime(from) && validTime(until) &&
        (from === null || until === null || from < until) && [null, "paid", "refunded", "free"].includes(tickets) &&
        ["details", "counts"].includes(view) && Number.isSafeInteger(limit) && limit>=1 && limit<=100 &&
        typeof summary === "boolean", 400, "Invalid attendance filter.");
      const start = from === null ? null : new Date(from).toISOString();
      const end = until === null ? null : new Date(until).toISOString();
      const matching = `FROM registrations r
        LEFT JOIN registration_ticket_kinds kind ON kind.registration_id=r.id WHERE r.event_id=? AND
        (?='' OR (?='cancelled' AND r.state='cancelled') OR (?='checked-in' AND r.state='registered' AND r.attended_at IS NOT NULL)
          OR (?='awaiting' AND r.state='registered' AND r.attended_at IS NULL))
        AND (? IS NULL OR r.registered_at>=?) AND (? IS NULL OR r.registered_at<?)
        AND (? IS NULL OR COALESCE(kind.kind, (
          SELECT t.state FROM ticket_orders t WHERE t.registration_id=r.id AND t.state IN ('paid','refunded')
          ORDER BY t.state LIMIT 1
        ), 'free')=?)`;
      const bindings = [eventId, attendance, attendance, attendance, attendance, start, start, end, end, tickets, tickets];
      const rows = view === "details" ? db.prepare("SELECT r.* " + matching + " ORDER BY r.registered_at,r.id LIMIT ? OFFSET ?")
        .all(...bindings, limit + 1, offset) : [];
      const counts = (summary || view === "counts") ? db.prepare(`SELECT COUNT(*) AS total,
        COUNT(*) FILTER(WHERE r.state='registered' AND r.attended_at IS NOT NULL) AS checked_in,
        COUNT(*) FILTER(WHERE r.state='registered' AND r.attended_at IS NULL) AS awaiting,
        COUNT(*) FILTER(WHERE r.state='cancelled') AS cancelled ${matching}`).get(...bindings) : null;
      return { registrations: rows.slice(0, limit),
        next_offset: rows.length > limit && offset + limit <= 50_000 ? offset + limit : null,
        ...(rows.length > limit && offset + limit > 50_000 && { truncated: true }), ...(counts && { counts }) };
    },
    stats() {
      return { registrations: db.prepare("SELECT count(*) AS n FROM registrations WHERE state='registered'").get().n };
    },
    close() { db.close(); },
  };
}
