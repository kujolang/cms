import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BookingError, candidateSlots, check, DAY, localClock } from "./schedule.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const email = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu;
const owns = Object.hasOwn;

export function allow(actor, permission) {
  return actor.permissions?.some((value) => value === "*" || value === permission ||
    (typeof value === "string" && value.endsWith(".*") && permission.startsWith(value.slice(0, -1))));
}

export function createBookingStore({ path, schedule, secret, publicOrigin, now = Date.now }) {
  check(typeof secret === "string" && secret.length >= 32, 400, "Set a stable booking receipt secret.");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
      service_id TEXT NOT NULL, staff_id TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
      time_zone TEXT NOT NULL, customer TEXT NOT NULL, email TEXT NOT NULL, consent_version TEXT NOT NULL,
      created_at INTEGER NOT NULL, cancelled_at INTEGER, cancelled_by TEXT, redacted_at INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS staff_reservations ON reservations(staff_id,starts_at,ends_at) WHERE cancelled_at IS NULL;
  `);
  const get = db.prepare("SELECT * FROM reservations WHERE id=?");
  const getRequest = db.prepare("SELECT * FROM reservations WHERE request_id=?");
  const conflicts = db.prepare("SELECT starts_at,ends_at FROM reservations WHERE staff_id=? AND starts_at<? AND ends_at>? AND cancelled_at IS NULL");
  const insert = db.prepare(`INSERT INTO reservations(id,request_id,fingerprint,service_id,staff_id,starts_at,ends_at,
    time_zone,customer,email,consent_version,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`);
  const cancel = db.prepare("UPDATE reservations SET cancelled_at=?,cancelled_by=? WHERE id=? AND cancelled_at IS NULL");
  const sign = (value) => createHmac("sha256", secret).update(value).digest("base64url");

  function tx(operation) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  function reservation(row, privateDetail = false) {
    const output = { id: row.id, service_id: row.service_id, staff_id: row.staff_id,
      starts_at: new Date(row.starts_at).toISOString(), ends_at: new Date(row.ends_at).toISOString(),
      time_zone: row.time_zone, state: row.cancelled_at === null ? "confirmed" : "cancelled" };
    if (privateDetail) return { ...output, customer: row.customer, email: row.email, consent_version: row.consent_version,
      cancelled_by: row.cancelled_by, redacted: row.redacted_at !== null };
    return output;
  }

  function receipt(row, reused) {
    const url = new URL("/cancel", publicOrigin);
    url.searchParams.set("id", row.id);
    url.searchParams.set("token", sign("cancel:" + row.id));
    const manage = new URL("/reschedule", publicOrigin);
    manage.searchParams.set("id", row.id);
    manage.searchParams.set("token", sign("move:" + row.id));
    return { booking: reservation(row), reused, cancel_url: url.href, reschedule_url: manage.href };
  }

  function movable(id, token) {
    check(typeof id === "string" && uuid.test(id) && typeof token === "string" && /^[a-z0-9_-]{43}$/iu.test(token) &&
      timingSafeEqual(Buffer.from(sign("move:" + id)), Buffer.from(token)), 404, "Booking link was not found.");
    const row = get.get(id);
    check(row, 404, "Booking was not found.");
    check(row.cancelled_at === null && row.starts_at > now() && row.redacted_at === null, 409, "This booking cannot be moved.");
    return row;
  }

  return {
    services() {
      return { services: [...schedule.services.values()], staff: [...schedule.staff.values()].map(({ id, name, time_zone, services }) =>
        ({ id, name, time_zone, services })) };
    },
    availability(serviceId, staffId, date) {
      const candidates = candidateSlots(schedule, { serviceId, staffId, date, now: now() });
      const windows = candidates.length ? conflicts.all(staffId, candidates.at(-1).end, candidates[0].start) : [];
      const slots = candidates.filter(({ start, end }) => !windows.some((row) => row.starts_at < end && row.ends_at > start))
        .map(({ start, end }) => ({ starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString() }));
      return { date, staff_id: staffId, service_id: serviceId, time_zone: schedule.staff.get(staffId).time_zone, slots };
    },
    reserve({ request_id, service_id, staff_id, starts_at, customer, email: address, consent, consentVersion }) {
      const name = typeof customer === "string" ? customer.trim() : "";
      const mailbox = typeof address === "string" ? address.trim().toLowerCase() : "";
      const start = typeof starts_at === "string" ? Date.parse(starts_at) : Number.NaN;
      check(typeof request_id === "string" && uuid.test(request_id) && Number.isFinite(start) &&
        new Date(start).toISOString() === starts_at && consent === true && name.length >= 2 && name.length <= 160 &&
        !/[\u0000-\u001f]/u.test(name) && mailbox.length <= 254 && email.test(mailbox), 400,
      "Use a valid available slot, customer name, email and affirmative consent.");
      const key = request_id.toLowerCase();
      const fingerprint = sign(JSON.stringify([service_id, staff_id, starts_at, name, mailbox, consentVersion]));
      const replay = (row) => {
        check(row.fingerprint === fingerprint, 409, "This request ID was already used.");
        return receipt(row, true);
      };
      const previous = getRequest.get(key);
      if (previous) return replay(previous);
      const staff = schedule.staff.get(staff_id);
      check(staff, 400, "Unknown staff member.");
      const selected = candidateSlots(schedule, { serviceId: service_id, staffId: staff_id,
        date: localClock(staff.clock, start).date, now: now() }).find((slot) => slot.start === start);
      check(selected, 409, "The offered slot is no longer available.");
      return tx(() => {
        const repeated = getRequest.get(key);
        if (repeated) return replay(repeated);
        check(conflicts.all(staff_id, selected.end, start).length === 0, 409, "The staff member is already booked.");
        const confirmed = insert.get(randomUUID(), key, fingerprint, service_id, staff_id, start, selected.end,
          staff.time_zone, name, mailbox, consentVersion, now());
        return receipt(confirmed, false);
      });
    },
    moveOptions(id, token, date) {
      const row = movable(id, token);
      const staff = schedule.staff.get(row.staff_id);
      check(staff, 409, "Contact the operator to change this booking.");
      const day = date ?? localClock(staff.clock, row.starts_at).date;
      return { booking: reservation(row), availability: this.availability(row.service_id, row.staff_id, day) };
    },
    reschedule({id, token, expected_start, starts_at}) {
      return tx(() => {
        const row = movable(id, token);
        const start = typeof starts_at === "string" ? Date.parse(starts_at) : NaN;
        check(Number.isFinite(start) && new Date(start).toISOString() === starts_at, 400, "Choose an available time.");
        check(expected_start === new Date(row.starts_at).toISOString(), 409, "Booking changed. Review its current time.");
        const staff = schedule.staff.get(row.staff_id);
        check(staff, 409, "Contact the operator to change this booking.");
        const selected = candidateSlots(schedule, {serviceId:row.service_id, staffId:row.staff_id,
          date: localClock(staff.clock, start).date, now:now()}).find(slot => slot.start === start);
        check(selected && !conflicts.all(row.staff_id,selected.end,start).length, 409, "That time is unavailable. Your booking is unchanged.");
        db.prepare("UPDATE reservations SET starts_at=?, ends_at=?, time_zone=? WHERE id=?").run(start,selected.end,staff.time_zone,id);
        return reservation(get.get(id));
      });
    },
    cancelPublic(id, token) {
      check(typeof id === "string" && uuid.test(id) && typeof token === "string" && /^[a-z0-9_-]{43}$/iu.test(token) &&
        timingSafeEqual(Buffer.from(sign("cancel:" + id)), Buffer.from(token)), 404, "Booking link was not found.");
      return tx(() => {
        const row = get.get(id);
        check(row, 404, "Booking was not found.");
        if (row.cancelled_at === null) {
          check(row.starts_at > now(), 409, "Contact the operator to cancel an appointment that has started.");
          cancel.run(now(), "customer", id);
        }
        return reservation(get.get(id));
      });
    },
    cancelOperator(actor, id) {
      check(allow(actor, "bookings.manage"), 403, "Booking manager permission is required.");
      return tx(() => {
        const row = get.get(id);
        if (!row) throw new BookingError(404, "Booking was not found.");
        cancel.run(now(), "user:" + actor.id, id);
        return reservation(get.get(id), true);
      });
    },
    list(actor, filters) { return this.shift(actor, filters).bookings; },
    shift(actor, { from, until, staff = "", state = "", service = "", zone = "", view = "details",
      limit = 100, offset = 0, summary = false }) {
      check(allow(actor, "bookings.read") || allow(actor, "bookings.manage"), 403, "Booking read permission is required.");
      check(Number.isFinite(from) && Number.isFinite(until) && from < until && until - from <= 31 * DAY, 400, "Select a range within 31 days.");
      const optionalKey = value => value === "" || (typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/u.test(value));
      check(optionalKey(staff) && optionalKey(service) && ["", "confirmed", "cancelled"].includes(state) &&
        (zone === "" || /^[A-Za-z0-9_+/-]{1,100}$/u.test(zone)) && ["details","schedule"].includes(view) &&
        Number.isSafeInteger(limit) && limit>=1 && limit<=100 && Number.isSafeInteger(offset) && offset>=0 && offset<=50_000 &&
        typeof summary === "boolean", 400, "Invalid booking shift filters.");
      const matching = `FROM reservations WHERE starts_at<? AND ends_at>? AND (?='' OR staff_id=?)
        AND (?='' OR (?='confirmed' AND cancelled_at IS NULL) OR (?='cancelled' AND cancelled_at IS NOT NULL))
        AND (?='' OR service_id=?) AND (?='' OR time_zone=?)`;
      const filters = [until, from, staff, staff, state, state, state, service, service, zone, zone];
      const rows = db.prepare("SELECT * " + matching + " ORDER BY starts_at,id LIMIT ? OFFSET ?").all(...filters, limit + 1, offset);
      const bookings = rows.slice(0, limit).map(row => reservation(row, view === "details"));
      const totals = summary ? db.prepare(`SELECT COUNT(*) AS appointments,
        COALESCE(SUM(CASE WHEN cancelled_at IS NULL THEN MIN(ends_at,?)-MAX(starts_at,?) ELSE 0 END),0)/60000.0 AS booked_minutes
        ${matching}`).get(until, from, ...filters) : null;
      return { bookings, next_offset: rows.length > limit && offset + limit <= 50_000 ? offset + limit : null,
        ...(rows.length > limit && offset + limit > 50_000 && { truncated: true }),
        ...(totals && { totals }) };
    },
    retention(actor, input) {
      check(allow(actor, "bookings.manage"), 403, "Booking manager permission is required.");
      const apply = owns(input, "apply") ? input.apply : false;
      check(typeof apply === "boolean" && Number.isSafeInteger(input.days) && input.days >= 30 && input.days <= 730,
        400, "Retention must be 30 to 730 days.");
      return tx(() => {
        const current = now();
        const rows = db.prepare("SELECT id FROM reservations WHERE ends_at<? AND redacted_at IS NULL ORDER BY ends_at,id LIMIT 101")
          .all(current - input.days * DAY);
        const batch = rows.slice(0, 100);
        if (apply) {
          const redact = db.prepare("UPDATE reservations SET customer='',email='',redacted_at=? WHERE id=?");
          for (const { id } of batch) redact.run(current, id);
        }
        return { matched: batch.length, applied: apply, ...(rows.length > batch.length && { more_available: true }) };
      });
    },
    stats() {
      return { upcoming: db.prepare("SELECT count(*) AS total FROM reservations WHERE starts_at>? AND cancelled_at IS NULL").get(now()).total };
    },
    close() { db.close(); },
  };
}
