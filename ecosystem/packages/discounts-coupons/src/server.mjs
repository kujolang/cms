import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openDiscounts, DiscountError } from "./discounts.mjs";
import { fetchJson, origin } from "./http.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 32 * 1024;
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new DiscountError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new DiscountError(413, "Request exceeds 32 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new DiscountError(413, "Request exceeds 32 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new DiscountError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new DiscountError(400, "Unsupported discount fields.");
  }
  return data;
}

export function createDiscountServer({
  cmsOrigin, statusBearer, integrationBearer, databasePath = ".data/discounts.sqlite", now,
} = {}) {
  const base = origin(cmsOrigin);
  if ([statusBearer, integrationBearer].some((value) => typeof value !== "string" || value.length < 32) ||
      statusBearer === integrationBearer) throw new Error("Use distinct discounts status and integration bearers of at least 32 characters.");
  const status = digest("Bearer " + statusBearer);
  const integration = digest("Bearer " + integrationBearer);
  const store = openDiscounts({ path: databasePath, now });

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024, cache: "no-store",
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new DiscountError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }
  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((item) => item.status === "active" && item.manifest?.key === "discounts_coupons")) {
      throw new DiscountError(404, "Discounts & Coupons is inactive.");
    }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new DiscountError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const bearer = request.headers.authorization ?? "";
      if (request.headers.origin) throw new DiscountError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(bearer), status)) throw new DiscountError(401, "A status bearer is required.");
        return send(response, 200, store.stats());
      }
      if (method === "POST" && ["/v1/preview", "/v1/redeem"].includes(pathname)) {
        if (!timingSafeEqual(digest(bearer), integration)) throw new DiscountError(401, "A discounts integration bearer is required.");
        await active();
        const fields = ["code", "currency", "lines", "order_id"];
        if (pathname === "/v1/redeem") fields.push("expected_coupon_version");
        const body = await read(request, fields);
        return send(response, 200, pathname === "/v1/preview" ? store.preview(body) : store.redeem(body));
      }

      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(bearer)?.[1];
      if (!token) throw new DiscountError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", token);
      const actor = identity.user;
      if (!identity.authenticated || !Number.isSafeInteger(actor?.id) || actor.id <= 0 || actor.status !== "active") {
        throw new DiscountError(401, "The CMS session is inactive.");
      }
      if (method === "GET" && pathname === "/v1/admin/coupons") {
        const filters = Object.fromEntries(searchParams);
        const offset = filters.offset ?? "0";
        if (searchParams.size !== Object.keys(filters).length ||
            Object.keys(filters).some(key => !["offset"].includes(key)) || !/^\d{1,5}$/u.test(offset)) {
          throw new DiscountError(400, "Invalid coupon list filters.");
        }
        return send(response, 200, { coupons: store.list(actor, Number(offset)) });
      }
      if (method === "GET" && pathname === "/v1/admin/redemptions") {
        const params = Object.fromEntries(searchParams);
        const { code, currency, minimum, from, before, offset = "0" } = params;
        const numeric = value => value === undefined ||
          (/^(0|[1-9][0-9]{0,15})$/u.test(value) && Number.isSafeInteger(Number(value)));
        const utc = value => value === undefined || Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
        if (searchParams.size !== Object.keys(params).length ||
            Object.keys(params).some(key => !["code", "currency", "minimum", "from", "before", "offset"].includes(key)) ||
            !numeric(minimum) || !/^(0|[1-9][0-9]{0,14})$/u.test(offset) || !utc(from) || !utc(before)) {
          throw new DiscountError(400, "Invalid redemption report filters.");
        }
        return send(response, 200, store.redemptionReport(actor, {
          code, currency, minimum: minimum === undefined ? null : Number(minimum),
          from: from === undefined ? null : Date.parse(from), before: before === undefined ? null : Date.parse(before), offset: Number(offset),
        }));
      }
      const redemption = /^\/v1\/admin\/redemptions\/([a-z0-9][a-z0-9_.:-]{0,127})$/iu.exec(pathname);
      if (method === "GET" && redemption) return send(response, 200, store.receipt(actor, redemption[1]));
      if (method === "POST" && pathname === "/v1/admin/coupons") return send(response, 200, store.setCoupon(actor,
        await read(request, ["code", "mode", "fixed_minor", "basis_points", "currencies", "eligible_skus", "minimum_by_currency",
          "starts_at", "ends_at", "usage_limit", "active", "expected_version"])));
      return send(response, 404, { error: "Unknown discount operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof DiscountError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Discounts & Coupons is temporarily unavailable." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createDiscountServer({
    cmsOrigin: process.env.DISCOUNTS_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    statusBearer: process.env.DISCOUNTS_STATUS_BEARER, integrationBearer: process.env.DISCOUNTS_INTEGRATION_BEARER,
    databasePath: process.env.DISCOUNTS_DATABASE_PATH,
  });
  const host = process.env.DISCOUNTS_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.DISCOUNTS_PORT ?? 4334), host, () => console.log("Discounts listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
