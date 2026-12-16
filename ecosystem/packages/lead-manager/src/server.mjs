import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { allowed, LeadError, openLeads, positive } from "./leads.mjs";
import { fetchJson, origin } from "./http.mjs";
const digest = (value) => createHash("sha256").update(value).digest();
const json = "application/json; charset=utf-8";
const html = "text/html; charset=utf-8";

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
  if (!form && mime !== "application/json") throw new LeadError(415, "Unsupported request body.");
  if (Number(request.headers["content-length"]) > 16_384) throw new LeadError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) throw new LeadError(413, "Request exceeds 16 KiB.");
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
  } catch { throw new LeadError(400, "Malformed request body."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new LeadError(400, "Unknown lead fields.");
  }
  return { data, form };
}

function htmlPage(title, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    title + "</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style></head><body><main><h1>" + title + "</h1>" + body + "</main></body></html>";
}

export function createLeadServer({
  cmsOrigin, crmOrigin, publicOrigin, crmBearer, formsBearer, statusBearer, receiptSecret,
  consentVersion = "website_v1", databasePath = ".data/leads.sqlite", now = Date.now,
} = {}) {
  const cmsBase = origin(cmsOrigin);
  const crmBase = origin(crmOrigin);
  const site = origin(publicOrigin);
  const credentials = [crmBearer, formsBearer, statusBearer, receiptSecret];
  if (credentials.some((value) => typeof value !== "string" || value.length < 32) ||
      new Set(credentials).size !== credentials.length || !/^[a-z][a-z0-9_-]{0,63}$/u.test(consentVersion)) {
    throw new Error("Set distinct lead service secrets and a valid consent version.");
  }
  const forms = digest("Bearer " + formsBearer);
  const status = digest("Bearer " + statusBearer);

  async function crm(body) {
    const reply = await fetchJson(crmBase + "/v1/integrations/intake", { method: "POST", body: JSON.stringify(body),
      headers: { authorization: "Bearer " + crmBearer, "content-type": "application/json" } });
    if (reply.status !== 200) throw new LeadError([409, 410].includes(reply.status) ? reply.status : 503, "CRM did not accept this lead.");
    return reply.data;
  }

  async function cms(path, session) {
    const reply = await fetchJson(cmsBase + path, { maxBytes: 2 * 1024 * 1024,
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) {
      throw new LeadError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    }
    return reply.data.data;
  }

  async function active() {
    const registry = await cms("/v1/extensions/catalog");
    if (!registry.plugins?.some((plugin) => plugin.status === "active" && plugin.manifest?.key === "lead_manager")) {
      throw new LeadError(404, "Lead Manager is inactive.");
    }
  }

  const leads = openLeads({ path: databasePath, receiptSecret, crm, now });
  let minute = -1;
  let submissions = 0;
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new LeadError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, site);
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      if (pathname === "/contact") {
        if (request.headers.origin && request.headers.origin !== site) throw new LeadError(403, "Use this site's contact form.");
        await active();
        if (method === "GET") return send(response, 200, htmlPage("Request a callback", '<form method="post"><input type="hidden" name="request_id" value="' +
          randomUUID() + '"><input type="hidden" name="website" value=""><label>Name <input name="name" required></label>' +
          '<label>Email <input name="email" type="email" required></label><label>How can we help? <textarea name="message" required></textarea></label>' +
          '<label><input type="checkbox" name="consent" value="true" required>I agree to be contacted about this request.</label><button>Send request</button></form>'), html);
        if (method === "POST") {
          const current = Math.floor(now() / 60_000);
          if (minute !== current) { minute = current; submissions = 0; }
          if (++submissions > 20) throw new LeadError(429, "Please try again later.");
          const { data, form } = await read(request, ["request_id", "name", "email", "message", "consent", "website"], true);
          if (!data.website) await leads.intake({ ...data, source: "website", consent_version: consentVersion });
          if (form) return send(response, 202, htmlPage("Request received", "<p>Thank you for your inquiry.</p>"), html);
          return send(response, 202, { received: true });
        }
      }
      const raw = request.headers.authorization ?? "";
      const supplied = digest(raw);
      if (request.headers.origin) throw new LeadError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(supplied, status)) throw new LeadError(401, "A status bearer is required.");
        return send(response, 200, leads.stats());
      }
      if (method === "POST" && pathname === "/v1/integrations/forms") {
        if (!timingSafeEqual(supplied, forms)) throw new LeadError(401, "A Forms integration bearer is required.");
        await active();
        const { data } = await read(request, ["request_id", "name", "email", "message", "consent", "consent_version", "source"]);
        return send(response, 200, await leads.intake(data));
      }

      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(raw)?.[1];
      if (!session) throw new LeadError(401, "A CMS user session is required.");
      const auth = await cms("/v1/auth/me", session);
      if (auth.authenticated !== true || !positive(auth.user?.id) || auth.user?.status !== "active") throw new LeadError(401, "The CMS session is inactive.");
      await active();
      if (method === "GET" && pathname === "/v1/leads") {
        if (new Set(searchParams.keys()).size !== searchParams.size ||
            [...searchParams.keys()].some(key => !["before", "limit", "due", "state", "owner", "source", "follow_from", "follow_until", "missing_follow_up", "summary"].includes(key))) {
          throw new LeadError(400, "Unknown or repeated query filter.");
        }
        const before = searchParams.get("before");
        const pageSize = searchParams.get("limit") ?? "100";
        if ((before !== null && !/^[1-9][0-9]{0,15}$/u.test(before)) || !/^[1-9][0-9]{0,2}$/u.test(pageSize) ||
            Number(pageSize) > 100) throw new LeadError(400, "Invalid lead page.");
        const limit = Number(pageSize);
        const numeric = value => {
          if (value === null) return null;
          if (!/^\d{1,16}$/u.test(value)) throw new LeadError(400,"Invalid lead queue value.");
          return Number(value);
        };
        const flag = name => {
          const value = searchParams.get(name);
          if (value !== null && !["true","false"].includes(value)) throw new LeadError(400,"Invalid lead queue flag.");
          return value === "true";
        };
        const owner = searchParams.get("owner");
        const { items, states } = leads.queue(auth.user,{ due:flag("due"),state:searchParams.get("state") ?? "",
          before:before===null ? null : Number(before),limit:limit+1,owner:owner==="unassigned" ? owner : numeric(owner),
          source:searchParams.get("source") ?? "",followFrom:numeric(searchParams.get("follow_from")),
          followUntil:numeric(searchParams.get("follow_until")),missingFollowUp:flag("missing_follow_up"),summary:flag("summary") });
        return send(response,200,{ leads:items.slice(0,limit),next_before:items.length>limit?items[limit-1].id:null,
          ...(states && { states }) });
      }
      const match = /^\/v1\/leads\/([1-9][0-9]{0,14})$/u.exec(pathname);
      if (match && method === "GET") return send(response, 200, leads.get(auth.user, Number(match[1])));
      if (match && method === "PATCH") {
        const { data } = await read(request, ["state", "owner_id", "follow_up", "note", "expected_version"]);
        if (data.owner_id !== undefined && data.owner_id !== null) {
          if (!allowed(auth.user, "leads.manage") || !positive(data.owner_id)) throw new LeadError(403, "A lead manager must select an owner.");
          const owner = await cms("/v1/users/" + data.owner_id, session);
          if (owner.status !== "active") throw new LeadError(400, "An active CMS owner is required.");
        }
        return send(response, 200, leads.update(auth.user, Number(match[1]), data));
      }
      return send(response, 404, { error: "Unknown lead operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof LeadError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Lead Manager could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => leads.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createLeadServer({
    cmsOrigin: process.env.LEAD_CMS_ORIGIN ?? "http://127.0.0.1:4200", crmOrigin: process.env.LEAD_CRM_ORIGIN ?? "http://127.0.0.1:4326",
    publicOrigin: process.env.LEAD_PUBLIC_ORIGIN ?? "http://127.0.0.1:4327", crmBearer: process.env.LEAD_CRM_BEARER,
    formsBearer: process.env.LEAD_FORMS_BEARER, statusBearer: process.env.LEAD_STATUS_BEARER,
    receiptSecret: process.env.LEAD_RECEIPT_SECRET, consentVersion: process.env.LEAD_CONSENT_VERSION, databasePath: process.env.LEAD_DATABASE_PATH,
  });
  const host = process.env.LEAD_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.LEAD_PORT ?? 4327), host, () => console.log("Lead Manager listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
