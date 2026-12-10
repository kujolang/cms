const key = /^[a-z][a-z0-9_-]{0,63}$/u;
const dayText = /^\d{4}-\d{2}-\d{2}$/u;
const windowText = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

export class BookingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const check = (condition, status, error) => { if (!condition) throw new BookingError(status, error); };

function minutes(value, allowMidnight = false) {
  if (allowMidnight && value === "24:00") return 1440;
  check(typeof value === "string" && windowText.test(value), 400, "Use an HH:MM opening time.");
  const [hours, mins] = value.split(":").map(Number);
  check(mins % 5 === 0, 400, "Opening times must align to five minutes.");
  return hours * 60 + mins;
}

function unit(value, min, max) {
  check(Number.isInteger(value) && value >= min && value <= max && value % 5 === 0, 400, "Invalid booking duration or slot increment.");
  return value;
}

function asList(value, size) {
  check(Array.isArray(value) && value.length > 0 && value.length <= size, 400, "Invalid schedule collection.");
  return value;
}

function label(value) {
  check(typeof value === "string" && value.trim().length && value.length <= 120 && !/[\u0000-\u001f]/u.test(value), 400, "Invalid schedule label.");
  return value.trim();
}

function calendarDate(value) {
  check(typeof value === "string" && dayText.test(value), 400, "Use a YYYY-MM-DD date.");
  const day = Date.parse(value + "T00:00:00.000Z");
  check(Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value, 400, "Invalid calendar date.");
  return day;
}

function compileClosures(rows, services, staff) {
  check(Array.isArray(rows) && rows.length <= 366, 400, "Define at most 366 dated closures.");
  const dates = new Map();
  for (const row of rows) {
    check(row && typeof row === "object" && !Array.isArray(row) &&
      Object.keys(row).every((field) => ["date", "staff_id", "service_id", "start", "end"].includes(field)),
    400, "Invalid closure fields.");
    calendarDate(row.date);
    check(!Object.hasOwn(row, "staff_id") || staff.has(row.staff_id), 400, "Closure references unknown staff.");
    check(!Object.hasOwn(row, "service_id") || services.has(row.service_id), 400, "Closure references an unknown service.");
    check(!staff.has(row.staff_id) || !services.has(row.service_id) ||
      staff.get(row.staff_id).services.includes(row.service_id), 400, "Closure staff do not offer this service.");
    const timed = Object.hasOwn(row, "start") || Object.hasOwn(row, "end");
    const start = timed ? minutes(row.start) : 0;
    const end = timed ? minutes(row.end, true) : 1440;
    check(start < end, 400, "Closure windows must end after they start.");
    if (!dates.has(row.date)) dates.set(row.date, []);
    dates.get(row.date).push({ staffId: row.staff_id, serviceId: row.service_id, start, end });
  }
  return dates;
}

export function compileSchedule(data) {
  check(data?.schema === "kujo.cms.bookings/v1", 400, "Invalid booking schedule schema.");
  const services = new Map();
  for (const row of asList(data.services, 30)) {
    check(typeof row?.id === "string" && key.test(row.id) && !services.has(row.id), 400, "Invalid service identity.");
    services.set(row.id, { id: row.id, name: label(row.name), duration: unit(row.duration_minutes, 5, 240), step: unit(row.step_minutes, 5, 60) });
  }
  const staff = new Map();
  for (const row of asList(data.staff, 30)) {
    check(typeof row?.id === "string" && key.test(row.id) && !staff.has(row.id) && typeof row.time_zone === "string",
      400, "Invalid staff identity or time zone.");
    const ids = [...new Set(asList(row.services, services.size))];
    check(ids.every((id) => services.has(id)), 400, "Staff reference an unknown service.");
    let clock;
    try { clock = new Intl.DateTimeFormat("en-CA", { timeZone: row.time_zone, year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); }
    catch { throw new BookingError(400, "Use a supported IANA time zone."); }
    check(row.hours && typeof row.hours === "object" && !Array.isArray(row.hours), 400, "Define staff opening hours.");
    const hours = new Map();
    for (const [day, windows] of Object.entries(row.hours)) {
      check(weekdays.includes(day) && Array.isArray(windows) && windows.length <= 4, 400, "Invalid weekly opening hours.");
      const times = windows.map((window) => {
        check(Array.isArray(window) && window.length === 2, 400, "Opening windows require start and end.");
        const start = minutes(window[0]);
        const end = minutes(window[1], true);
        check(start < end, 400, "Opening windows must end after they start.");
        return { start, end };
      }).sort((left, right) => left.start - right.start);
      check(times.every((time, index) => index === 0 || time.start >= times[index - 1].end), 400, "Opening windows overlap.");
      hours.set(day, times);
    }
    staff.set(row.id, { id: row.id, name: label(row.name), time_zone: row.time_zone, services: ids, clock, hours });
  }
  const advance = unit(data.advance_minutes ?? 30, 5, 240);
  const horizon = data.horizon_days ?? 60;
  check(Number.isInteger(horizon) && horizon >= 1 && horizon <= 90, 400, "Booking horizon must be 1 to 90 days.");
  const closures = compileClosures(Object.hasOwn(data, "closures") ? data.closures : [], services, staff);
  return { services, staff, advance, horizon, closures };
}

export function localClock(formatter, instant) {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return { date: parts.year + "-" + parts.month + "-" + parts.day, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function candidateSlots(config, { serviceId, staffId, date, now }) {
  const service = config.services.get(serviceId);
  const person = config.staff.get(staffId);
  check(service && person?.services.includes(serviceId), 400, "Select an offered service and staff member.");
  const anchor = calendarDate(date);
  const today = localClock(person.clock, now).date;
  const last = localClock(person.clock, now + config.horizon * DAY).date;
  check(date >= today && date <= last, 400, "Date is outside the booking horizon.");
  const nextDate = new Date(anchor + DAY).toISOString().slice(0, 10);
  const windows = person.hours.get(weekdays[new Date(anchor).getUTCDay()]) ?? [];
  if (!windows.length) return [];
  const closures = (config.closures.get(date) ?? []).filter((closure) =>
    (!closure.staffId || closure.staffId === staffId) && (!closure.serviceId || closure.serviceId === serviceId));
  if (closures.some(({ start, end }) => start === 0 && end === 1440)) return [];
  const output = [];
  const soonest = now + config.advance * MINUTE;
  for (let start = anchor - DAY; start < anchor + 2 * DAY; start += 5 * MINUTE) {
    if (start < soonest || start > now + config.horizon * DAY) continue;
    const local = localClock(person.clock, start);
    if (local.date !== date) continue;
    const expectedEnd = local.minute + service.duration;
    if (!windows.some((window) => local.minute >= window.start && expectedEnd <= window.end &&
        (local.minute - window.start) % service.step === 0)) continue;
    if (closures.some((closure) => local.minute < closure.end && expectedEnd > closure.start)) continue;
    const end = start + service.duration * MINUTE;
    const ending = localClock(person.clock, end);
    const endMinute = ending.date === date ? ending.minute : ending.date === nextDate && ending.minute === 0 ? 1440 : -1;
    if (endMinute === expectedEnd) output.push({ start, end });
  }
  return output;
}
