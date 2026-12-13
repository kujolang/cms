import { constants } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { open } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { AffiliateError, code, commission, compilePrograms, openLedger, order, signer } from "./attribution.mjs";
import { parseIsoInstant } from "./iso-instant.mjs";

const hash = value => createHash("sha256").update(value).digest();
const bearer = /^[A-Za-z0-9_-]{32,128}$/u;
function send(response, status, value, extra={}) {
  return response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", ...extra }).end(JSON.stringify(value));
}
async function body(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new AffiliateError(415, "Expected JSON");
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw new AffiliateError(413, "Referral request is too large");
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new AffiliateError(400, "Invalid referral request"); }
}

export function createAffiliateServer({ cmsOrigin, siteOrigin, commerceOrigin, commerceBearer,
  integrationBearer, signingKey, databasePath, programs, now = Date.now }) {
  const cms = origin(cmsOrigin);
  const site = origin(siteOrigin);
  const shop = origin(commerceOrigin);
  if (![commerceBearer, integrationBearer, signingKey].every(item => typeof item === "string" && bearer.test(item)) ||
      new Set([commerceBearer, integrationBearer, signingKey]).size !== 3) throw new Error("Configure three distinct affiliate secrets");
  const api = hash("Bearer " + integrationBearer);
  const policy = compilePrograms(programs);
  const security = signer(signingKey, now);
  const ledger = openLedger(databasePath);
  async function active() {
    const catalog = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 2 * 1024 * 1024 });
    if (catalog.data?.ok !== true) throw new AffiliateError(503, "CMS cannot verify affiliate activation");
    return catalog.data.data.plugins?.some(item => item.status === "active" && item.manifest?.key === "affiliate_manager");
  }
  async function verifiedOrder(id) {
    const paid = await fetchJson(shop + "/v1/integrations/affiliates/" + id, {
      headers: { Authorization: "Bearer " + commerceBearer },
    });
    if (paid.status >= 500) throw new AffiliateError(503, "Commerce settlement is unavailable");
    if (paid.status !== 200 || paid.data?.order_id !== id) throw new AffiliateError(409, "Commerce could not verify the order");
    return paid.data;
  }
  async function reportingUser(headers) {
    const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
    if (!session || headers.origin) throw new AffiliateError(401, "A trusted CMS session is required");
    const profile = await fetchJson(cms + "/v1/auth/me", { headers: { "x-cms-session": session } });
    const user = profile.data?.data?.user;
    if (profile.data?.data?.authenticated !== true || user?.status !== "active" ||
        !user.permissions?.some(permission => ["*", "affiliates.*", "affiliates.report"].includes(permission))) {
      throw new AffiliateError(403, "Affiliate reporting permission is required");
    }
  }
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (!url?.startsWith("/") || url.startsWith("//") || url.length > 1500) throw new AffiliateError(404, "Unknown referral route");
      const { pathname, searchParams } = new URL(url, site);
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const referral = /^\/r\/([^/]+)$/u.exec(pathname)?.[1];
      if (method === "GET" && referral && code.test(referral)) {
        const program = policy.get(referral);
        if (!program || !await active()) throw new AffiliateError(404, "Referral is unavailable");
        const destination = new URL(program.destination, site);
        destination.searchParams.set("referral", security.issue(program));
        return send(response, 303, { destination: program.destination }, { Location: destination.href });
      }
      if (method === "POST" && pathname === "/v1/conversions") {
        if (headers.origin || !timingSafeEqual(api, hash(headers.authorization ?? ""))) throw new AffiliateError(401, "Trusted sales caller required");
        const input = await body(request);
        if (!input || Object.keys(input).length !== 3 || typeof input.order_id !== "string" || !order.test(input.order_id) ||
            input.consent !== true) throw new AffiliateError(400, "Verified order and attribution consent are required");
        const ref = security.open(input.referral_token);
        const prior = ledger.existing(input.order_id, ref.ref_hash);
        if (prior) return send(response, 200, prior);
        const program = policy.get(ref.name);
        if (!program || program.revision !== ref.revision || !await active()) throw new AffiliateError(409, "Referral terms are no longer available");
        const paid = await verifiedOrder(input.order_id);
        const receipt = ledger.record(commission(program, paid, ref, now), ref.ref_hash, now());
        return send(response, receipt.reused ? 200 : 201, receipt);
      }
      if (method === "POST" && pathname === "/v1/report/reconcile") {
        await reportingUser(headers);
        const input = await body(request);
        if (!input || Object.keys(input).length !== 1 || typeof input.order_id !== "string" || !order.test(input.order_id)) {
          throw new AffiliateError(400, "Provide one conversion order ID");
        }
        const conversion = ledger.conversion(input.order_id);
        return send(response, 200, ledger.checkSettlement(conversion, await verifiedOrder(input.order_id), now()));
      }
      if (method === "GET" && pathname === "/v1/report") {
        await reportingUser(headers);
        const supported = ["from", "until", "offset", "affiliate", "currency", "settlement", "checked_before", "limit", "summary"];
        const filters = [...searchParams.keys()];
        if (new Set(filters).size !== filters.length || filters.some(key => !supported.includes(key))) {
          throw new AffiliateError(400, "Use each supported report filter at most once");
        }
        const until = searchParams.has("until") ? parseIsoInstant(searchParams.get("until"), { allowDate: true }) : now() + 1;
        const from = searchParams.has("from") ? parseIsoInstant(searchParams.get("from"), { allowDate: true }) : until - 30 * 86400_000;
        if (!Number.isFinite(until) || !Number.isFinite(from) || until <= from || until - from > 366 * 86400_000) {
          throw new AffiliateError(400, "Use a valid report period of up to one year");
        }
        const offset = searchParams.get("offset") ?? "0";
        if (!/^\d{1,6}$/u.test(offset)) throw new AffiliateError(400, "Use a valid report offset");
        const checked = searchParams.get("checked_before");
        const limit = searchParams.get("limit") ?? "200";
        const summary = searchParams.get("summary");
        if ((checked !== null && !/^\d{1,16}$/u.test(checked)) || !/^\d{1,3}$/u.test(limit) ||
            (summary !== null && !["true", "false"].includes(summary))) throw new AffiliateError(400, "Invalid report filter");
        return send(response, 200, { from: new Date(from).toISOString(), until: new Date(until).toISOString(),
          ...ledger.report(from, until, Number(offset), searchParams.get("affiliate"), { currency: searchParams.get("currency"),
            settlement: searchParams.get("settlement"), checkedBefore: checked === null ? null : Number(checked),
            limit: Number(limit), summary: summary === "true" }), disbursements: "not_enabled" });
      }
      throw new AffiliateError(404, "Unknown referral route");
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof AffiliateError ? error.status : 503,
        { error: error instanceof AffiliateError ? error.message : "Affiliate service is temporarily unavailable" });
    }
  });
  server.on("close", ledger.close);
  return server;
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let length = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      length += chunk.length;
      if (length > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.AFFILIATES_PORT ?? 4342);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid AFFILIATES_PORT");
  createAffiliateServer({ cmsOrigin: process.env.CMS_ORIGIN, siteOrigin: process.env.AFFILIATES_SITE_ORIGIN,
    commerceOrigin: process.env.COMMERCE_ORIGIN, commerceBearer: process.env.COMMERCE_AFFILIATES_BEARER,
    integrationBearer: process.env.AFFILIATES_INTEGRATION_BEARER, signingKey: process.env.AFFILIATES_SIGNING_KEY,
    databasePath: process.env.AFFILIATES_DB ?? "./private/affiliates.sqlite",
    programs: await loadConfiguration(process.env.AFFILIATES_PROGRAMS),
  }).listen(port, "127.0.0.1");
}
