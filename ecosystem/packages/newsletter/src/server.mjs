import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { resendSender, resendVerifier, sandboxSender } from "./provider.mjs";
import { createNewsletterStore, NewsletterError } from "./store.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const html = "text/html; charset=utf-8";
const json = "application/json; charset=utf-8";
const submissionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function send(response, status, data, type = json) {
  const body = type === json ? JSON.stringify(data) : data;
  response.writeHead(status, { "cache-control": "no-store", "content-type": type, "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'sha256-lynkxtYW0IIyELEyekKma51Onq/dM66BwWz/+qkyDGs='; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

function page(title, content) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    title + "</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style></head><body><main><h1>" + title + "</h1>" + content + "</main></body></html>";
}

function mediaType(request) {
  return request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
}

async function readBody(request) {
  if (Number(request.headers["content-length"]) > 32_768) throw new NewsletterError(413, "Request exceeds 32 KiB.");
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32_768) throw new NewsletterError(413, "Request exceeds 32 KiB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function parse(request, keys, allowForm = false) {
  const mime = mediaType(request);
  const form = allowForm && mime === "application/x-www-form-urlencoded";
  if (!form && mime !== "application/json") throw new NewsletterError(415, "Unsupported request content type.");
  const raw = await readBody(request);
  let value;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    if (form) {
      const fields = new URLSearchParams(text);
      if (new Set(fields.keys()).size !== fields.size) throw new Error("duplicate");
      value = Object.fromEntries(fields);
      if (value.consent === "true") value.consent = true;
    } else value = JSON.parse(text);
  } catch { throw new NewsletterError(400, "Malformed request body."); }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new NewsletterError(400, "Unknown request fields.");
  }
  return { value, form, text };
}

function resendOutcome(raw, now) {
  let event;
  try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
  catch { throw new NewsletterError(400, "Malformed Resend webhook body."); }
  const status = event?.type === "email.delivered" ? "delivered" : event?.type === "email.bounced" ? "bounced" : null;
  if (!status) return null;
  const data = event.data;
  const at = typeof event.created_at === "string" ? Date.parse(event.created_at) : NaN;
  if (!Number.isFinite(at) || at <= 0 || at > now + 300_000 || typeof data?.email_id !== "string" || !submissionId.test(data.email_id) ||
      !Array.isArray(data.to) || data.to.length !== 1 || typeof data.to[0] !== "string" || data.to[0].length > 254) {
    throw new NewsletterError(400, "Invalid Resend delivery outcome.");
  }
  return { emailId: data.email_id, recipient: data.to[0].toLowerCase(), status, at };
}

export function createNewsletterServer({
  cmsOrigin, publicOrigin, adminBearer, linkSecret, consentVersion = "v1", segments = ["general"],
  databasePath = ".data/newsletter.sqlite", deliver, workerSeconds = 30, now = Date.now,
  formsOrigin, formsBearer, formsNotificationKey, resendWebhookSecret,
} = {}) {
  const cms = origin(cmsOrigin);
  const publicSite = origin(publicOrigin);
  if (typeof adminBearer !== "string" || adminBearer.length < 32 || adminBearer === linkSecret) {
    throw new Error("Use distinct operational secrets for admin bearer and link signing.");
  }
  if (typeof consentVersion !== "string" || !/^[a-z0-9._-]{1,64}$/iu.test(consentVersion) || typeof deliver !== "function") {
    throw new Error("Configure a consent version and delivery provider.");
  }
  if (!Number.isSafeInteger(workerSeconds) || workerSeconds < 0 || workerSeconds > 3600) throw new Error("Invalid worker interval.");
  const forms = formsOrigin && origin(formsOrigin);
  if ((forms || formsBearer || formsNotificationKey) && (!forms ||
      ![formsBearer, formsNotificationKey].every(value => typeof value === "string" && /^[A-Za-z0-9._~-]{32,200}$/u.test(value)) ||
      new Set([formsBearer, formsNotificationKey, adminBearer, linkSecret]).size !== 4)) {
    throw new Error("Configure a Forms origin and distinct newsletter Forms credentials.");
  }
  const admin = digest("Bearer " + adminBearer);
  if (resendWebhookSecret && [adminBearer, linkSecret, formsBearer, formsNotificationKey].includes(resendWebhookSecret)) {
    throw new Error("Use a distinct Resend webhook signing secret.");
  }
  const verifyResend = resendWebhookSecret ? resendVerifier(resendWebhookSecret, now) : null;
  const store = createNewsletterStore({ databasePath, secret: linkSecret, segments, publicOrigin: publicSite, send: deliver, now });
  let signupMinute = -1;
  let signups = 0;
  let timer;
  let running;
  let reportedWorkerFailure = false;

  async function active() {
    const response = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 4 * 1024 * 1024 });
    if (!Array.isArray(response.data?.data?.plugins)) throw new NewsletterError(503, "CMS extension state is unavailable.");
    return response.data.data.plugins.some((item) => item.status === "active" && item.manifest?.key === "newsletter");
  }

  async function processQueue() {
    if (!await active()) throw new NewsletterError(409, "Newsletter is inactive.");
    return store.work();
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 2048) {
        throw new NewsletterError(400, "Invalid request URL.");
      }
      const { pathname, searchParams } = new URL(request.url, publicSite);
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });

      if (method === "POST" && pathname === "/v1/integrations/resend/webhook") {
        if (!verifyResend) throw new NewsletterError(404, "Unknown operation.");
        if (request.headers.origin) throw new NewsletterError(401, "Signed Resend delivery is required.");
        if (mediaType(request) !== "application/json") throw new NewsletterError(415, "Unsupported request content type.");
        const raw = await readBody(request);
        if (!verifyResend(request.headers, raw)) throw new NewsletterError(401, "Signed Resend delivery is required.");
        const outcome = resendOutcome(raw, now());
        if (outcome) store.recordOutcome(outcome);
        return send(response, 200, { accepted: true });
      }

      if (method === "POST" && pathname === "/v1/integrations/forms/submitted") {
        const signature = /^sha256=([a-f0-9]{64})$/u.exec(request.headers["x-kujo-signature"] ?? "")?.[1];
        if (!forms || request.headers.origin || !signature) throw new NewsletterError(401, "Signed Forms delivery is required.");
        const { value, text } = await parse(request, ["event", "data"]);
        const expected = createHmac("sha256", formsNotificationKey).update(text).digest();
        if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw new NewsletterError(401, "Signed Forms delivery is required.");
        const event = value.data;
        const submitted = Date.parse(event?.created_at);
        if (value.event !== "forms.submitted" || !event || Object.keys(event).length !== 4 ||
            !submissionId.test(event.id ?? "") || request.headers["idempotency-key"] !== event.id ||
            typeof event.form_key !== "string" || !/^[a-z][a-z0-9_-]{1,47}$/u.test(event.form_key) ||
            !Number.isSafeInteger(event.revision) || event.revision <= 0 || typeof event.created_at !== "string" ||
            !Number.isFinite(submitted) || submitted > now() + 60_000 || submitted <= now() - 86_400_000) {
          throw new NewsletterError(400, "Invalid or expired Forms notification.");
        }
        if (!await active()) throw new NewsletterError(503, "Newsletter is inactive.");
        const projection = await fetchJson(forms + "/v1/integrations/newsletter/" + event.id, { maxBytes: 4096,
          headers: { authorization: "Bearer " + formsBearer } });
        if (projection.status === 404) return send(response, 202, { accepted: true, eligible: false });
        if (projection.status !== 200) throw new NewsletterError(503, "Forms projection is unavailable.");
        const fields = projection.data;
        if (fields?.id !== event.id || fields.form_key !== event.form_key || fields.revision !== event.revision ||
            fields.created_at !== event.created_at || fields.consent !== true || fields.consent_version !== consentVersion ||
            !segments.includes(fields.segment)) throw new NewsletterError(409, "Forms consent or segment configuration does not match.");
        return send(response, 202, store.subscribeForm(event.id, { email: fields.email, consent: true,
          consentVersion: fields.consent_version, segment: fields.segment }));
      }

      const submit = pathname === "/subscribe" || pathname === "/confirm" || pathname === "/unsubscribe";
      if (submit && request.headers.origin && request.headers.origin !== publicSite) {
        throw new NewsletterError(403, "Use the newsletter site's own form.");
      }
      if (pathname === "/subscribe" && method === "GET") {
        if (!await active()) throw new NewsletterError(404, "Newsletter is inactive.");
        const choices = segments.map((segment) => '<option value="' + segment + '">' + segment + "</option>").join("");
        return send(response, 200, page("Subscribe to the newsletter", '<form method="post"><label>Email <input name="email" type="email" required></label>' +
          '<label>List <select name="segment">' + choices + '</select></label><label><input type="checkbox" name="consent" value="true" required>' +
          "I agree to receive the newsletter. I can unsubscribe at any time.</label><button>Send confirmation</button></form>"), html);
      }
      if (pathname === "/subscribe" && method === "POST") {
        const current = Math.floor(now() / 60_000);
        if (current !== signupMinute) { signupMinute = current; signups = 0; }
        if (++signups > 30) throw new NewsletterError(429, "Please try again later.");
        if (!await active()) throw new NewsletterError(404, "Newsletter is inactive.");
        const { value, form } = await parse(request, ["email", "segment", "consent"], true);
        const result = store.subscribe({ ...value, consentVersion });
        if (form) return send(response, 202, page("Check your inbox", "<p>If confirmation is needed, you will receive a link.</p>"), html);
        return send(response, 202, result);
      }
      if (["/confirm", "/unsubscribe"].includes(pathname) && method === "GET") {
        const token = searchParams.getAll("token").length === 1 ? searchParams.get("token") : null;
        if (!/^[a-z0-9._-]{80}$/iu.test(token ?? "")) throw new NewsletterError(400, "Invalid link.");
        const title = pathname === "/confirm" ? "Confirm your subscription" : "Unsubscribe from the newsletter";
        return send(response, 200, page(title, '<form method="post" action="' + pathname + '"><input type="hidden" name="token" value="' +
          token + '"><button>' + title + "</button></form>"), html);
      }
      if (["/confirm", "/unsubscribe"].includes(pathname) && method === "POST") {
        const { value, form } = await parse(request, ["token"], true);
        const result = pathname === "/confirm" ? store.confirm(value.token) : store.unsubscribe(value.token);
        if (form) return send(response, 200, page(pathname === "/confirm" ? "Subscription confirmed" : "You are unsubscribed", ""), html);
        return send(response, 200, result);
      }

      const supplied = digest(request.headers.authorization ?? "");
      if (request.headers.origin || !timingSafeEqual(supplied, admin)) throw new NewsletterError(401, "The newsletter operator bearer is required.");
      if (method === "GET" && pathname === "/v1/status") return send(response, 200, store.stats());
      if (method === "GET" && pathname === "/v1/subscribers") {
        const filters = Object.fromEntries(searchParams);
        const offset = filters.offset ?? "0";
        if (searchParams.size !== Object.keys(filters).length ||
            Object.keys(filters).some(key => !["segment", "offset"].includes(key)) || !/^\d{1,5}$/u.test(offset)) {
          throw new NewsletterError(400, "Invalid subscriber filters.");
        }
        return send(response, 200, { subscribers: store.subscribers(filters.segment ?? "all", Number(offset)) });
      }
      if (method === "GET" && pathname === "/v1/campaigns") {
        const filters = Object.fromEntries(searchParams);
        if (searchParams.size !== Object.keys(filters).length ||
            Object.keys(filters).some(key => !["segment", "state", "since", "offset"].includes(key))) {
          throw new NewsletterError(400, "Use each supported campaign filter at most once.");
        }
        const { segment, state, since, offset } = filters;
        const instant = since === undefined ? null : Date.parse(since);
        if (since !== undefined && (!Number.isFinite(instant) || new Date(instant).toISOString() !== since) ||
            offset !== undefined && !/^(0|[1-9][0-9]{0,14})$/u.test(offset)) {
          throw new NewsletterError(400, "Use a canonical UTC time and a valid offset.");
        }
        return send(response, 200, store.campaigns({ segment, state, since: instant, offset: Number(offset ?? 0) }));
      }
      if (method === "POST" && pathname === "/v1/campaigns") {
        const { value } = await parse(request, ["subject", "body", "segment"]);
        return send(response, 201, store.create(value));
      }
      const campaign = /^\/v1\/campaigns\/([a-f0-9-]{36})(?:\/(schedule|preview))?$/u.exec(pathname);
      if (campaign && method === "GET" && !campaign[2]) return send(response, 200, store.report(campaign[1]));
      if (campaign && method === "GET" && campaign[2] === "preview") return send(response, 200, store.preview(campaign[1]));
      if (campaign && method === "POST" && campaign[2] === "schedule") {
        const { value } = await parse(request, ["at"]);
        return send(response, 200, store.schedule(campaign[1], value.at));
      }
      if (method === "POST" && pathname === "/v1/work") return send(response, 200, await processQueue());
      return send(response, 404, { error: "Unknown operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof NewsletterError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Newsletter is temporarily unavailable." });
    }
  });
  server.maxConnections = 64;
  if (workerSeconds > 0) server.once("listening", () => {
    timer = setInterval(() => {
      running ??= processQueue().then(() => { reportedWorkerFailure = false; }, error => {
        if (error instanceof NewsletterError && error.status === 409) return;
        if (!reportedWorkerFailure) process.emitWarning("Newsletter background processing failed. Pending jobs remain available for retry.", {
          code: "NEWSLETTER_WORKER",
        });
        reportedWorkerFailure = true;
      }).finally(() => { running = undefined; });
    }, workerSeconds * 1000).unref();
  });
  server.once("close", () => {
    clearInterval(timer);
    if (running) void running.finally(() => store.close());
    else store.close();
  });
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const mode = process.env.NEWSLETTER_PROVIDER;
  if (!["resend", "sandbox"].includes(mode)) throw new Error("Select NEWSLETTER_PROVIDER=resend or sandbox.");
  const deliver = mode === "resend" ? resendSender({ apiKey: process.env.NEWSLETTER_RESEND_API_KEY,
    from: process.env.NEWSLETTER_FROM, postalAddress: process.env.NEWSLETTER_POSTAL_ADDRESS })
    : sandboxSender(process.env.NEWSLETTER_SANDBOX_DIR ?? ".data/newsletter-mail");
  const server = createNewsletterServer({
    cmsOrigin: process.env.NEWSLETTER_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    publicOrigin: process.env.NEWSLETTER_PUBLIC_ORIGIN ?? "http://127.0.0.1:4325",
    adminBearer: process.env.NEWSLETTER_ADMIN_BEARER, linkSecret: process.env.NEWSLETTER_LINK_SECRET,
    consentVersion: process.env.NEWSLETTER_CONSENT_VERSION, segments: process.env.NEWSLETTER_SEGMENTS?.split(","),
    databasePath: process.env.NEWSLETTER_DATABASE_PATH, workerSeconds: Number(process.env.NEWSLETTER_WORK_SECONDS ?? 30), deliver,
    formsOrigin: process.env.NEWSLETTER_FORMS_ORIGIN, formsBearer: process.env.NEWSLETTER_FORMS_BEARER,
    formsNotificationKey: process.env.NEWSLETTER_FORMS_NOTIFICATION_KEY,
    resendWebhookSecret: mode === "resend" ? process.env.NEWSLETTER_RESEND_WEBHOOK_SECRET : undefined,
  });
  const host = process.env.NEWSLETTER_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.NEWSLETTER_PORT ?? 4325), host,
    () => console.log("Newsletter (" + mode + ") listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
