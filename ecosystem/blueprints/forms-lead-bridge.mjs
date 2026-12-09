import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const key = /^[a-z][a-z0-9_-]{1,63}$/u;
function origin(value) {
  const url = new URL(value);
  if (!(url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new TypeError("Configure an HTTPS service origin or loopback HTTP origin");
  }
  return url.origin;
}

async function envelope(request) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") return null;
  const parts = [];
  let length = 0;
  for await (const buffer of request.iterator({ destroyOnReturn: false })) {
    length += buffer.length;
    if (length > 2048) return null;
    parts.push(buffer);
  }
  return Buffer.concat(parts);
}

function done(response, status) {
  response.writeHead(status, { "cache-control": "no-store", ...(status === 413 && { connection: "close" }) });
  response.end();
}

export function createFormsLeadBridge({ forms, leads, signingKey, formsBearer, leadBearer, formKeys, fetcher = fetch } = {}) {
  const formsOrigin = origin(forms);
  const leadOrigin = origin(leads);
  const secrets = [signingKey, formsBearer, leadBearer];
  if (secrets.some(value => typeof value !== "string" || value.length < 32) || new Set(secrets).size !== secrets.length) {
    throw new TypeError("Configure three distinct integration credentials");
  }
  if (!Array.isArray(formKeys) || formKeys.length < 1 || formKeys.length > 50 ||
      formKeys.some(value => typeof value !== "string" || !key.test(value))) throw new TypeError("Configure approved lead form keys");
  const permitted = new Set(formKeys);
  const server = createServer({ requestTimeout: 5000, headersTimeout: 4000, maxHeaderSize: 8192 }, (request, response) => {
    async function processEvent() {
      if (request.url !== "/forms/submitted" || request.method !== "POST") return done(response, 404);
      const supplied = request.headers["x-kujo-signature"];
      if (typeof supplied !== "string" || !/^sha256=[0-9a-f]{64}$/u.test(supplied)) return done(response, 401);
      const bytes = await envelope(request);
      if (!bytes) return done(response, 413);
      const expected = createHmac("sha256", signingKey).update(bytes).digest();
      if (!timingSafeEqual(expected, Buffer.from(supplied.slice(7), "hex"))) return done(response, 401);
      let event;
      try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { return done(response, 400); }
      const { data } = event ?? {};
      if (event?.event !== "forms.submitted" || typeof data?.id !== "string" || !uuid.test(data.id) ||
          typeof data.form_key !== "string" || !key.test(data.form_key) ||
          !Number.isSafeInteger(data.revision) || data.revision < 1 ||
          request.headers["idempotency-key"] !== data.id) return done(response, 400);
      if (!permitted.has(data.form_key)) return done(response, 204);
      const signal = AbortSignal.timeout(3500);
      const projection = await fetcher(formsOrigin + "/v1/integrations/leads/" + data.id, {
        headers: { Authorization: "Bearer " + formsBearer }, redirect: "error", signal,
      });
      if (!projection.ok) {
        await projection.body?.cancel();
        return done(response, projection.status === 404 ? 204 : 502);
      }
      const reader = projection.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        while (true) {
          const { done: eof, value } = await reader.read();
          if (eof) break;
          size += value.length;
          if (size > 16_384) { await reader.cancel(); return done(response, 502); }
          chunks.push(Buffer.from(value));
        }
      } finally { reader.releaseLock(); }
      const lead = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (lead.request_id !== data.id || lead.source !== data.form_key || lead.consent !== true) return done(response, 502);
      const { request_id, name, email, message, consent, consent_version, source } = lead;
      const accepted = await fetcher(leadOrigin + "/v1/integrations/forms", {
        method: "POST", headers: { Authorization: "Bearer " + leadBearer, "Content-Type": "application/json" },
        body: JSON.stringify({ request_id, name, email, message, consent, consent_version, source }),
        redirect: "error", signal,
      });
      await accepted.body?.cancel();
      return done(response, accepted.ok ? 204 : 502);
    }
    void processEvent().catch(() => { if (!response.headersSent) done(response, 502); });
  });
  server.maxConnections = 32;
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const bridge = createFormsLeadBridge({
    forms: process.env.BRIDGE_FORMS_ORIGIN, leads: process.env.BRIDGE_LEAD_ORIGIN,
    formKeys: process.env.BRIDGE_FORM_KEYS?.split(","),
    signingKey: process.env.BRIDGE_SIGNATURE_KEY, formsBearer: process.env.BRIDGE_FORMS_BEARER,
    leadBearer: process.env.BRIDGE_LEAD_BEARER,
  });
  bridge.listen(Number(process.env.BRIDGE_PORT ?? 4334), process.env.BRIDGE_HOST ?? "127.0.0.1");
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => bridge.close());
}
