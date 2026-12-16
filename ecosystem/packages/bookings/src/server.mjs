import { constants } from "node:fs";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { open } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BookingError, compileSchedule, localClock } from "./schedule.mjs";
import { createBookingStore } from "./store.mjs";
import { fetchJson, origin } from "./http.mjs";
const digest = (value) => createHash("sha256").update(value).digest();
const json = "application/json; charset=utf-8";
const html = "text/html; charset=utf-8";
import { parseIsoInstant } from "./iso-instant.mjs";

function send(response, status, data, type = json) {
  const body = type === json ? JSON.stringify(data) : data;
  response.writeHead(status, { "cache-control": "no-store", "content-type": type, "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'sha256-lynkxtYW0IIyELEyekKma51Onq/dM66BwWz/+qkyDGs='; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields, allowForm = false) {
  const mime = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  const form = allowForm && mime === "application/x-www-form-urlencoded";
  if (!form && mime !== "application/json") throw new BookingError(415, "Unsupported request body.");
  if (Number(request.headers["content-length"]) > 16_384) throw new BookingError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) throw new BookingError(413, "Request exceeds 16 KiB.");
    chunks.push(chunk);
  }
  let data;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    if (form) {
      const params = new URLSearchParams(text);
      if (new Set(params.keys()).size !== params.size) throw new Error("Duplicate form field.");
      data = Object.fromEntries(params);
      if (data.consent === "true") data.consent = true;
    } else data = JSON.parse(text);
  } catch { throw new BookingError(400, "Malformed request body."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new BookingError(400, "Unknown booking fields.");
  }
  return { data, form };
}

function htmlPage(title, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    title + "</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style></head><body><main><h1>" + title + "</h1>" + body + "</main></body></html>";
}

const escape = (value) => String(value).replace(/[&<>"']/gu, (part) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[part]);
const option = (id, name, selected) => '<option value="' + escape(id) + '"' + (selected ? " selected" : "") + ">" + escape(name) + "</option>";

export function createBookingServer({
  cmsOrigin, publicOrigin, statusBearer, receiptSecret, config, consentVersion = "booking_v1",
  databasePath = ".data/bookings.sqlite", now = Date.now,
} = {}) {
  const base = origin(cmsOrigin);
  const site = origin(publicOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32 || statusBearer === receiptSecret ||
      !/^[a-z][a-z0-9_-]{0,63}$/u.test(consentVersion)) throw new Error("Configure distinct booking credentials and a consent version.");
  const operator = digest("Bearer " + statusBearer);
  const schedule = compileSchedule(config);
  const store = createBookingStore({ path: databasePath, schedule, secret: receiptSecret, publicOrigin: site, now });
  let period = -1;
  let slotsRead = 0;
  let writes = 0;

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024, headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new BookingError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }

  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((plugin) => plugin.status === "active" && plugin.manifest?.key === "bookings")) {
      throw new BookingError(404, "Bookings is inactive.");
    }
  }

  function admit(write) {
    const current = Math.floor(now() / 60_000);
    if (current !== period) { period = current; slotsRead = 0; writes = 0; }
    if (write ? ++writes > 20 : ++slotsRead > 60) throw new BookingError(429, "Please try again later.");
  }

  function timeOptions(time, zone) {
    const format = new Intl.DateTimeFormat("en-US", { timeZone: time.time_zone, hour: "numeric", minute: "2-digit", timeZoneName: "shortOffset" });
    let local;
    if (zone) {
      try {
        if (zone.length > 80 || !/^[a-zA-Z0-9_+/-]+$/.test(zone)) throw new Error();
        local = new Intl.DateTimeFormat("en-US", { timeZone: zone, month:"short", day:"numeric", hour:"numeric", minute:"2-digit",timeZoneName:"shortOffset" });
      } catch { throw new BookingError(400, "Enter a time zone such as America/Detroit."); }
    }
    return time.slots.map(slot => option(slot.starts_at, format.format(new Date(slot.starts_at)) +
      (local ? " · Your time " + local.format(new Date(slot.starts_at)) : ""), false)).join("");
  }
  function renderDate(params) {
    const list = store.services();
    const staffId = params.get("staff") ?? list.staff[0].id;
    const person = schedule.staff.get(staffId);
    if (!person) throw new BookingError(400, "Unknown staff member.");
    const requestedService = params.get("service");
    const serviceId = person.services.includes(requestedService) ? requestedService : person.services[0];
    const date = params.get("date") ?? localClock(person.clock, now()).date;
    const time = store.availability(serviceId, staffId, date);
    const choices = list.staff.map((item) => option(item.id, item.name, item.id === person.id)).join("");
    const offers = list.services.filter((item) => person.services.includes(item.id)).map((item) => option(item.id, item.name, item.id === serviceId)).join("");
    const filters = '<form method="get" action="/book"><label>Staff <select name="staff">' + choices +
      '</select></label><label>Service <select name="service">' + offers +
      '</select></label><label>Date <input name="date" type="date" required value="' + escape(date) +
      '"></label><p>Dates use ' + escape(time.time_zone) + '.</p><label>Your time zone (optional) <input name="zone" placeholder="America/Detroit" value="' +
      escape(params.get("zone") ?? "") + '"></label><button>Check availability</button></form>';
    if (!time.slots.length) return htmlPage("Book an appointment", filters + "<p>No slots are currently available on this date.</p>");
    const times = timeOptions(time, params.get("zone"));
    const fields = '<input type="hidden" name="request_id" value="' + randomUUID() +
      '"><input type="hidden" name="service_id" value="' + escape(serviceId) +
      '"><input type="hidden" name="staff_id" value="' + escape(staffId) + '">';
    return htmlPage("Book an appointment", filters + '<form method="post" action="/v1/bookings">' + fields +
      '<label>Time <select name="starts_at">' + times + '</select></label><label>Name <input name="customer" required></label>' +
      '<label>Email <input type="email" name="email" required></label><label><input type="checkbox" name="consent" value="true" required>' +
      "I agree to be contacted about this appointment.</label><button>Reserve appointment</button></form>");
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new BookingError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, site);
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      if (method === "GET" && ["/book", "/v1/services", "/v1/availability"].includes(pathname)) {
        admit(false);
        await active();
        if (pathname === "/book") return send(response, 200, renderDate(searchParams), html);
        if (pathname === "/v1/services") return send(response, 200, store.services());
        if (["service", "staff", "date"].some(key => searchParams.getAll(key).length > 1)) {
          throw new BookingError(400, "Repeated availability filter.");
        }
        return send(response, 200, store.availability(searchParams.get("service"), searchParams.get("staff"), searchParams.get("date")));
      }
      if (pathname === "/reschedule" && ["GET","POST"].includes(method)) {
        if (request.headers.origin && request.headers.origin !== site) throw new BookingError(403, "Use the original form.");
        admit(method === "POST");
        await active();
        if (method === "POST") {
          const { data, form } = await read(request, ["id","token","expected_start","starts_at"], true);
          const result = store.reschedule(data);
          return form ? send(response, 200, htmlPage("Booking moved", "<p>New start " + escape(result.starts_at) +
            ". Your existing management links still work.</p>"), html) : send(response, 200, result);
        }
        const id = searchParams.get("id"), token = searchParams.get("token");
        const {booking,availability} = store.moveOptions(id,token,searchParams.get("date"));
        const hidden = '<input type="hidden" name="id" value="' + escape(id) + '"><input type="hidden" name="token" value="' + escape(token) + '">';
        const options = timeOptions(availability, searchParams.get("zone"));
        return send(response,200,htmlPage("Move your appointment",
          '<p>Current start ' + escape(booking.starts_at) + '</p><form method="get" action="/reschedule">' + hidden +
          '<label>Date in ' + escape(availability.time_zone) + ' <input required type="date" name="date" value="' + escape(availability.date) +
          '"></label><label>Your time zone <input name="zone" value="' + escape(searchParams.get("zone") ?? "") +
          '"></label><button>Check availability</button></form>' +
          (options ? '<form method="post" action="/reschedule">' + hidden + '<input type="hidden" name="expected_start" value="' +
            escape(booking.starts_at) + '"><label>New time <select name="starts_at">' + options +
            '</select></label><button>Confirm move</button></form>' : '<p>Choose another day. Your existing appointment is unchanged.</p>')),html);
      }
      if (method === "POST" && ["/v1/bookings", "/cancel"].includes(pathname)) {
        if (request.headers.origin && request.headers.origin !== site) throw new BookingError(403, "Use this service's original form.");
        admit(true);
        if (pathname === "/cancel") {
          const { data, form } = await read(request, ["id", "token"], true);
          const result = store.cancelPublic(data.id, data.token);
          return form ? send(response, 200, htmlPage("Booking cancelled", "<p>The appointment is now cancelled.</p>"), html) : send(response, 200, result);
        }
        await active();
        const { data, form } = await read(request, ["request_id", "service_id", "staff_id", "starts_at", "customer", "email", "consent"], true);
        const result = store.reserve({ ...data, consentVersion });
        return form ? send(response, 201, htmlPage("Booking confirmed", '<p>Keep both private management links.</p><a href="' +
          escape(result.cancel_url) + '">Manage cancellation</a> <a href="' + escape(result.reschedule_url) + '">Change time</a>'), html) : send(response, result.reused ? 200 : 201, result);
      }
      if (method === "GET" && pathname === "/cancel") {
        if (["id", "token"].some(key => searchParams.getAll(key).length !== 1)) {
          throw new BookingError(404, "Booking link was not found.");
        }
        const id = searchParams.get("id");
        const token = searchParams.get("token");
        if (!/^[a-f0-9-]{36}$/iu.test(id ?? "") || !/^[a-z0-9_-]{43}$/iu.test(token ?? "")) throw new BookingError(404, "Booking link was not found.");
        return send(response, 200, htmlPage("Cancel your booking", '<form method="post" action="/cancel"><input type="hidden" name="id" value="' +
          id + '"><input type="hidden" name="token" value="' + token + '"><button>Confirm cancellation</button></form>'), html);
      }
      const raw = request.headers.authorization ?? "";
      if (request.headers.origin) throw new BookingError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(raw), operator)) throw new BookingError(401, "A status bearer is required.");
        return send(response, 200, store.stats());
      }
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(raw)?.[1];
      if (!session) throw new BookingError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", session);
      const actor = identity.user;
      if (identity.authenticated !== true || !Number.isSafeInteger(actor?.id) || actor.status !== "active") throw new BookingError(401, "The CMS session is inactive.");
      if (method === "GET" && pathname === "/v1/admin/bookings") {
        if (new Set(searchParams.keys()).size !== searchParams.size ||
            [...searchParams.keys()].some(key => !["from", "until", "staff", "state", "service", "zone", "view", "offset", "limit", "summary"].includes(key))) {
          throw new BookingError(400, "Unknown or repeated query filter.");
        }
        const from = parseIsoInstant(searchParams.get("from"), { allowDate: true });
        const until = parseIsoInstant(searchParams.get("until"), { allowDate: true });
        const boundedNumber = (name, fallback) => {
          const raw = searchParams.get(name);
          if (raw === null) return fallback;
          if (!/^\d{1,5}$/u.test(raw)) throw new BookingError(400, "Invalid shift pagination.");
          return Number(raw);
        };
        const summary = searchParams.get("summary");
        if (summary !== null && !["true", "false"].includes(summary)) throw new BookingError(400, "Invalid shift summary flag.");
        return send(response, 200, store.shift(actor, { from, until, staff: searchParams.get("staff") ?? "",
          state: searchParams.get("state") ?? "", service: searchParams.get("service") ?? "", zone: searchParams.get("zone") ?? "",
          view: searchParams.get("view") ?? "details", offset: boundedNumber("offset", 0), limit: boundedNumber("limit", 100),
          summary: summary === "true" }));
      }
      const adminCancel = /^\/v1\/admin\/bookings\/([a-f0-9-]{36})\/cancel$/u.exec(pathname);
      if (method === "POST" && adminCancel) return send(response, 200, store.cancelOperator(actor, adminCancel[1]));
      if (method === "POST" && pathname === "/v1/admin/retention") return send(response, 200, store.retention(actor, (await read(request, ["days", "apply"])).data));
      return send(response, 404, { error: "Unknown booking operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof BookingError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Bookings could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

async function loadConfiguration(path) {
  const limit = 128 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 128 KiB.");
    const chunks = [];
    let length = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      length += chunk.length;
      if (length > limit) throw new Error("Configuration exceeds 128 KiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const configPath = process.env.BOOKING_CONFIG ?? "examples/schedule.json";
  const config = await loadConfiguration(configPath);
  const server = createBookingServer({ config, cmsOrigin: process.env.BOOKING_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    publicOrigin: process.env.BOOKING_PUBLIC_ORIGIN ?? "http://127.0.0.1:4328", statusBearer: process.env.BOOKING_STATUS_BEARER,
    receiptSecret: process.env.BOOKING_RECEIPT_SECRET, consentVersion: process.env.BOOKING_CONSENT_VERSION, databasePath: process.env.BOOKING_DATABASE_PATH });
  const host = process.env.BOOKING_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.BOOKING_PORT ?? 4328), host, () => console.log("Bookings listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
