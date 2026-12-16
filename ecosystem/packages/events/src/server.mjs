import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EventsError, openEvents, publicEvent, validSlug } from "./events.mjs";
import { fetchJson, origin } from "./http.mjs";
const digest = (value) => createHash("sha256").update(value).digest();
const json = "application/json; charset=utf-8";
const html = "text/html; charset=utf-8";
const orderReference = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const privateBearer = /^[A-Za-z0-9._~-]{32,200}$/u;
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
  if (!form && mime !== "application/json") throw new EventsError(415, "Unsupported request body.");
  if (Number(request.headers["content-length"]) > 16_384) throw new EventsError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) throw new EventsError(413, "Request exceeds 16 KiB.");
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
  } catch { throw new EventsError(400, "Malformed request body."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new EventsError(400, "Unknown event fields.");
  }
  return { data, form };
}

const eventClock = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
});
function eventTime(instant) {
  return '<time datetime="' + escape(instant) + '">' + eventClock.format(new Date(instant)) + ' UTC</time>';
}

function htmlPage(title, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    title + "</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style></head><body><main><h1>" + title + "</h1>" + body + "</main></body></html>";
}

const escape = (value) => String(value).replace(/[&<>"']/gu, (part) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[part]);

export function createEventsServer({
  cmsOrigin, statusBearer, databasePath = ".data/events.sqlite", now = Date.now,
  paymentsOrigin, paymentsCheckoutBearer, paymentsSettlementBearer,
} = {}) {
  const base = origin(cmsOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32) throw new Error("Set EVENTS_STATUS_BEARER to at least 32 characters.");
  const aggregate = digest("Bearer " + statusBearer);
  const payments = paymentsOrigin && origin(paymentsOrigin);
  if ((payments || paymentsCheckoutBearer || paymentsSettlementBearer) && (!payments ||
      ![paymentsCheckoutBearer, paymentsSettlementBearer].every(value => typeof value === "string" && privateBearer.test(value)) ||
      new Set([paymentsCheckoutBearer, paymentsSettlementBearer, statusBearer]).size !== 3)) {
    throw new Error("Configure a dedicated Events payment connector and distinct credentials.");
  }
  const settlement = payments ? digest("Bearer " + paymentsSettlementBearer) : null;
  const store = openEvents({ path: databasePath, now });
  let minute = -1;
  let requests = 0;

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 3 * 1024 * 1024,
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new EventsError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }

  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((plugin) => plugin.status === "active" && plugin.manifest?.key === "events")) {
      throw new EventsError(404, "Events is inactive.");
    }
  }

  async function visible(slug) {
    if (!validSlug(slug)) throw new EventsError(404, "Published event was not found.");
    const row = await cms("/v1/entries/by-slug/event/" + encodeURIComponent(slug));
    const event = publicEvent(row);
    return { ...event, places_remaining: event.ticket_url ? null : store.places(event) };
  }

  async function payableEvent(id) {
    if (id === null) return null;
    try {
      const event = publicEvent(await cms("/v1/entries/" + id));
      await active();
      return event;
    } catch (error) {
      if (error instanceof EventsError && [404, 422].includes(error.status)) return null;
      throw error;
    }
  }

  async function schedule(params) {
    if (["from", "until"].some(key => params.getAll(key).length > 1)) {
      throw new EventsError(400, "Repeated schedule filter.");
    }
    const from = params.has("from") ? parseIsoInstant(params.get("from"), { allowDate: true }) : now();
    const until = params.has("until") ? parseIsoInstant(params.get("until"), { allowDate: true }) : from + 180 * 86_400_000;
    if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until || until - from > 366 * 86_400_000) {
      throw new EventsError(400, "Provide a date range within one year.");
    }
    const payload = await cms("/v1/entries?content_type=event&status=published&limit=200" +
      "&fields=id,content_type_key,title,slug,status,excerpt,meta_json");
    if (!Array.isArray(payload?.items) || payload.items.length > 200 || !Number.isSafeInteger(payload.total) ||
        payload.total < payload.items.length || (payload.total > 0 && payload.items.length === 0)) {
      throw new EventsError(503, "CMS event schedule page is invalid.");
    }
    const result = [];
    for (const row of payload.items) {
      try {
        const item = publicEvent(row);
        if (Date.parse(item.ends_at) > from && Date.parse(item.starts_at) < until) result.push(item);
      } catch (error) {
        if (!(error instanceof EventsError)) throw error;
      }
    }
    result.sort((left, right) => left.starts_at.localeCompare(right.starts_at) || left.id - right.id);
    return { events: result.slice(0, 50), truncated: payload.total > payload.items.length || result.length > 50 };
  }

  function renderEvent(event) {
    const agenda = event.agenda.map((item) => "<li>" + eventTime(item.starts_at) + " · " + escape(item.title) + "</li>").join("");
    const speakers = event.speakers.map((speaker) => "<li><strong>" + escape(speaker.name) + "</strong> " + escape(speaker.bio) + "</li>").join("");
    let price = "";
    if (event.ticket_price) {
      const { currency, amount_minor } = event.ticket_price;
      const format = new Intl.NumberFormat("en", { style: "currency", currency });
      price = "<p>Ticket price " + escape(format.format(amount_minor / 10 ** format.resolvedOptions().maximumFractionDigits)) + "</p>";
    }
    const tickets = event.ticket_url ? '<p><a href="' + escape(event.ticket_url) + '">External tickets</a></p>' :
      price + "<p>" + event.places_remaining + " " + (event.ticket_price ? "paid ticket spaces" : "spaces") + " available for CMS account holders.</p>";
    return htmlPage(escape(event.title), "<p>" + escape(event.description) + "</p><p>" + eventTime(event.starts_at) +
      " · " + escape(event.venue.name) + " · " + escape(event.venue.address) + "</p>" + tickets +
      (agenda ? "<h2>Agenda</h2><ul>" + agenda + "</ul>" : "") + (speakers ? "<h2>Speakers</h2><ul>" + speakers + "</ul>" : ""));
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new EventsError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const eventRoute = /^\/(v1\/)?events(?:\/([a-z][a-z0-9_-]{0,63}))?$/u.exec(pathname);
      if (eventRoute && method === "GET") {
        const current = Math.floor(now() / 60_000);
        if (current !== minute) { minute = current; requests = 0; }
        if (++requests > 100) throw new EventsError(429, "Please try again later.");
        await active();
        if (eventRoute[2]) {
          const event = await visible(eventRoute[2]);
          return eventRoute[1] ? send(response, 200, event) : send(response, 200, renderEvent(event), html);
        }
        const list = await schedule(searchParams);
        if (eventRoute[1]) return send(response, 200, list);
        const links = list.events.map((event) => '<li><a href="/events/' + event.slug + '">' + escape(event.title) +
          "</a> · " + eventTime(event.starts_at) + "</li>").join("");
        return send(response, 200, htmlPage("Upcoming events", links ? "<ul>" + links + "</ul>" : "<p>No upcoming events.</p>"), html);
      }

      const authorization = request.headers.authorization ?? "";
      if (request.headers.origin) throw new EventsError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(authorization), aggregate)) throw new EventsError(401, "A connector bearer is required.");
        return send(response, 200, store.stats());
      }
      const integrationOrder = /^\/v1\/integrations\/orders\/([a-f0-9-]{36})$/u.exec(pathname);
      const paymentRoute = pathname === "/v1/integrations/payments" || pathname === "/v1/integrations/refunds";
      if (integrationOrder || paymentRoute) {
        if (!settlement || !timingSafeEqual(digest(authorization), settlement)) throw new EventsError(401, "Trusted payment credentials are required.");
        if (method === "GET" && integrationOrder && orderReference.test(integrationOrder[1])) {
          const order = store.ticket(integrationOrder[1]);
          return send(response, 200, { order_id: order.order_id, status: order.status, total_minor: order.total_minor, currency: order.currency });
        }
        if (method === "POST" && pathname === "/v1/integrations/payments") {
          const { data } = await read(request, ["order_id", "event_id", "amount_minor", "currency", "status"]);
          const event = await payableEvent(store.settlementEvent(data));
          return send(response, 200, store.payment(data, event));
        }
        if (method === "POST" && pathname === "/v1/integrations/refunds") {
          return send(response, 200, store.refund((await read(request, ["order_id", "refund_id", "provider_refund_id", "amount_minor", "currency", "status"])).data));
        }
        throw new EventsError(404, "Unknown verified payment operation.");
      }
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(authorization)?.[1];
      if (!session) throw new EventsError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", session);
      const actor = identity.user;
      if (!identity.authenticated || !Number.isSafeInteger(actor?.id) || actor.status !== "active") throw new EventsError(401, "The CMS identity is inactive.");

      const checkout = /^\/v1\/events\/([a-z][a-z0-9_-]{0,63})\/checkout$/u.exec(pathname);
      if (method === "POST" && checkout) {
        if (!payments) throw new EventsError(503, "Paid checkout is not configured.");
        const { data } = await read(request, ["request_id"]);
        await active();
        const order = store.reserve(actor, await visible(checkout[1]), data.request_id);
        if (order.status !== "held") return send(response, 200, order);
        const reply = await fetchJson(payments + "/v1/integrations/checkout", { method: "POST", maxBytes: 8192,
          headers: { authorization: "Bearer " + paymentsCheckoutBearer, "content-type": json },
          body: JSON.stringify({ order_id: order.order_id }), signal: AbortSignal.timeout(8000) });
        if (reply.status !== 200 || reply.data?.order_id !== order.order_id) throw new EventsError(503, "Retry the same ticket checkout.");
        if (!reply.data.checkout_url) return send(response, 200, store.ticket(order.order_id, actor));
        const hosted = new URL(reply.data.checkout_url);
        if (hosted.origin !== "https://checkout.stripe.com" || hosted.username || hosted.password ||
            !/^\/c\/pay\/cs_test_[A-Za-z0-9_]{6,160}$/u.test(hosted.pathname) || hosted.href.length > 2400) {
          throw new EventsError(503, "The hosted test checkout could not be verified.");
        }
        return send(response, 200, { ...order, checkout_url: hosted.href });
      }
      const myTicket = /^\/v1\/me\/tickets\/([a-f0-9-]{36})$/u.exec(pathname);
      if (method === "GET" && myTicket && orderReference.test(myTicket[1])) return send(response, 200, store.ticket(myTicket[1], actor));
      const waiting = /^\/v1\/me\/events\/([a-z][a-z0-9_-]{0,63})\/waitlist(?:\/(join|leave))?$/u.exec(pathname);
      if (waiting && method === (waiting[2] ? "POST" : "GET")) {
        await active();
        return send(response,200,store.waitlist(actor,await visible(waiting[1]),waiting[2]));
      }
      const register = /^\/v1\/events\/([a-z][a-z0-9_-]{0,63})\/registrations$/u.exec(pathname);
      if (method === "POST" && register) {
        await active();
        const event = await visible(register[1]);
        const result = store.register(actor, event);
        return send(response, result.reused ? 200 : 201, result);
      }
      if (method === "GET" && pathname === "/v1/me/registrations") {
        const params = [...searchParams];
        if (new Set(searchParams.keys()).size !== params.length ||
            params.some(([key, value]) => !["limit", "offset"].includes(key) || !/^\d{1,5}$/u.test(value))) {
          throw new EventsError(400, "Invalid registration history query.");
        }
        const page = store.registrationHistory(actor, Object.fromEntries(params.map(([key, value]) => [key, Number(value)])));
        if (params.length === 0 && page.next_offset === null) return send(response, 200, { registrations: page.registrations });
        return send(response, 200, page);
      }
      const registration = /^\/v1\/registrations\/([a-f0-9-]{36})\/(cancel|attendance)$/u.exec(pathname);
      if (method === "POST" && registration?.[2] === "cancel") return send(response, 200, store.cancel(actor, registration[1]));
      if (method === "POST" && registration?.[2] === "attendance") {
        return send(response, 200, store.attendance(actor, registration[1], (await read(request, ["present"])).data.present));
      }
      const roster = /^\/v1\/admin\/events\/([1-9][0-9]{0,14})\/registrations$/u.exec(pathname);
      if (method === "GET" && roster) {
        const number = name => {
          const value = searchParams.get(name);
          if (value === null) return null;
          if (!/^\d{1,16}$/u.test(value)) throw new EventsError(400, "Invalid roster numeric filter.");
          return Number(value);
        };
        if (new Set(searchParams.keys()).size !== searchParams.size ||
            [...searchParams.keys()].some(key => !["offset", "limit", "attendance", "from", "until", "tickets", "view", "summary"].includes(key))) {
          throw new EventsError(400, "Unknown or repeated query filter.");
        }
        const summary = searchParams.get("summary");
        if (summary !== null && !["true", "false"].includes(summary)) throw new EventsError(400, "Invalid roster summary flag.");
        return send(response, 200, store.rosterPage(actor, Number(roster[1]), {
          offset: number("offset") ?? 0, limit: number("limit") ?? 100, attendance: searchParams.get("attendance") ?? "",
          from: number("from"), until: number("until"), tickets: searchParams.get("tickets"), view: searchParams.get("view") ?? "details",
          summary: summary === "true",
        }));
      }
      return send(response, 404, { error: "Unknown event operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof EventsError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Events could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createEventsServer({ cmsOrigin: process.env.EVENTS_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    statusBearer: process.env.EVENTS_STATUS_BEARER, databasePath: process.env.EVENTS_DATABASE_PATH,
    paymentsOrigin: process.env.EVENTS_PAYMENTS_ORIGIN, paymentsCheckoutBearer: process.env.EVENTS_PAYMENTS_CHECKOUT_BEARER,
    paymentsSettlementBearer: process.env.EVENTS_PAYMENTS_SETTLEMENT_BEARER });
  const host = process.env.EVENTS_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.EVENTS_PORT ?? 4329), host, () => console.log("Events listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
