import { randomUUID } from "node:crypto";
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
  return { id: row.id, slug: row.slug, title: text(row.title, 220), description: text(row.excerpt ?? "", 500, true),
    starts_at, ends_at, venue, speakers, agenda, capacity: meta.capacity, ticket_url };
}

export function openEvents({ path, now = Date.now }) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY, event_id INTEGER NOT NULL, event_slug TEXT NOT NULL, user_id INTEGER NOT NULL,
      state TEXT NOT NULL, registered_at TEXT NOT NULL, cancelled_at TEXT, attended_at TEXT,
      attendance_by INTEGER, UNIQUE(event_id,user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS active_registrations ON registrations(event_id,state);
  `);
  const get = db.prepare("SELECT * FROM registrations WHERE id=?");
  const find = db.prepare("SELECT * FROM registrations WHERE event_id=? AND user_id=?");
  const count = db.prepare("SELECT count(*) AS n FROM registrations WHERE event_id=? AND state='registered'");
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
  return {
    places(event) { return Math.max(0, event.capacity - count.get(event.id).n); },
    register(actor, event) {
      check(id(actor.id), 403, "A CMS user must register.");
      return tx(() => {
        const prior = find.get(event.id, actor.id);
        if (prior?.state === "registered") return { ...view(prior), reused: true };
        check(!event.ticket_url, 409, "This event uses external ticket registration.");
        check(Date.parse(event.starts_at) > now(), 409, "Registration is closed.");
        check(count.get(event.id).n < event.capacity, 409, "The event is at capacity.");
        const row = db.prepare(`INSERT INTO registrations VALUES(?,?,?,?,'registered',?,NULL,NULL,NULL)
          ON CONFLICT(event_id,user_id) DO UPDATE SET event_slug=excluded.event_slug,state='registered',
          registered_at=excluded.registered_at,cancelled_at=NULL,attended_at=NULL,attendance_by=NULL RETURNING *`)
          .get(prior?.id ?? randomUUID(), event.id, event.slug, actor.id, stamp());
        return { ...view(row), reused: false };
      });
    },
    mine(actor) {
      return db.prepare("SELECT * FROM registrations WHERE user_id=? ORDER BY registered_at DESC,id LIMIT 100").all(actor.id).map(view);
    },
    cancel(actor, reservationId) {
      return tx(() => {
        const prior = get.get(reservationId);
        check(prior && (prior.user_id === actor.id || manager(actor)), 404, "Registration was not found.");
        if (prior.state === "cancelled") return view(prior);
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
    roster(actor, eventId, offset) {
      check(manager(actor), 403, "Events manager permission is required.");
      check(id(eventId) && Number.isSafeInteger(offset) && offset >= 0 && offset <= 50_000, 400, "Invalid roster filters.");
      return db.prepare("SELECT * FROM registrations WHERE event_id=? ORDER BY registered_at,id LIMIT 100 OFFSET ?").all(eventId, offset);
    },
    stats() {
      return { registrations: db.prepare("SELECT count(*) AS n FROM registrations WHERE state='registered'").get().n };
    },
    close() { db.close(); },
  };
}
