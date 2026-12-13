import { constants } from "node:fs";
import { createServer } from "node:http";
import { open } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { orderId, openFulfillment } from "./fulfillment.mjs";
import { origin, fetchJson } from "./http.mjs";
import { compileRates, ShippingError } from "./quotes.mjs";

function send(response, status, value) {
  return response.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(value));
}

async function read(request, allowed) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new ShippingError(415, "Expected JSON");
  let size = 0;
  const chunks = [];
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > 8192) throw new ShippingError(413, "Shipping payload is too large");
    chunks.push(part);
  }
  let input;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ShippingError(400, "Invalid JSON"); }
  if (!input || Array.isArray(input) || typeof input !== "object" || allowed && Object.keys(input).some(name => !allowed.includes(name))) {
    throw new ShippingError(400, "Invalid shipping payload");
  }
  return input;
}

export function createShippingServer({ cmsOrigin, commerceOrigin, lookupBearer, databasePath, rates }) {
  const cms = origin(cmsOrigin);
  const commerce = origin(commerceOrigin);
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(lookupBearer ?? "")) throw new Error("Configure a separate order lookup bearer");
  const quote = compileRates(rates);
  const shipments = openFulfillment(databasePath);
  async function active() {
    const reply = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 2 * 1024 * 1024 });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new ShippingError(503, "CMS shipping readiness is unavailable");
    if (!reply.data.data.plugins?.some(plugin => plugin.status === "active" && plugin.manifest?.key === "shipping")) {
      throw new ShippingError(404, "Shipping is inactive");
    }
  }
  async function operator(request) {
    const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(request.headers.authorization ?? "")?.[1];
    if (!token || request.headers.origin) throw new ShippingError(401, "A trusted operator session is required");
    const user = (await fetchJson(cms + "/v1/auth/me", { headers: { "x-cms-session": token } })).data?.data?.user;
    if (user?.status !== "active" || !user.permissions?.some(permission => ["*", "shipping.*", "shipping.manage"].includes(permission))) {
      throw new ShippingError(403, "Shipping management permission is required");
    }
  }
  async function eligible(id, method) {
    const order = await fetchJson(commerce + "/v1/integrations/fulfillment/" + id, { headers: { Authorization: "Bearer " + lookupBearer } });
    if (order.status >= 500) throw new ShippingError(503, "Commerce order lookup is unavailable");
    if (order.status !== 200 || order.data?.order_id !== id || order.data.status !== "paid" ||
        order.data.fully_refunded !== false) {
      throw new ShippingError(409, "A verified paid order with a remaining balance is required for fulfillment");
    }
    if (order.data.has_physical_items !== true || order.data.shipping_method !== method) {
      throw new ShippingError(409, "Fulfillment requires physical items and the shipping method recorded at checkout");
    }
  }
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url } = request;
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      await active();
      if (method === "POST" && url === "/v1/quote") return send(response, 200, quote(await read(request)));
      if (method === "GET" && /^\/v1\/shipments(?:\?|$)/u.test(url ?? "")) {
        await operator(request);
        const query = new URL(url, cms).searchParams;
        if (new Set(query.keys()).size !== query.size ||
            [...query.keys()].some(key => !["offset", "state", "method", "from", "until", "order", "limit", "summary"].includes(key))) {
          throw new ShippingError(400, "Unknown or repeated query filter.");
        }
        const offset = query.get("offset") ?? "0";
        if (!/^\d{1,5}$/u.test(offset)) throw new ShippingError(400, "Invalid shipment queue offset");
        const number = key => {
          const value = query.get(key);
          if (value === null) return null;
          if (!/^\d{1,16}$/u.test(value)) throw new ShippingError(400, "Invalid shipment queue value");
          return Number(value);
        };
        const summary = query.get("summary");
        if (summary !== null && !["true", "false"].includes(summary)) throw new ShippingError(400, "Invalid shipment summary flag");
        return send(response, 200, shipments.queue(query.get("state") ?? "pending", Number(offset), {
          method: query.get("method"), from: number("from"), until: number("until"), order: query.get("order") ?? "recent",
          limit: number("limit") ?? 50, summary: summary === "true",
        }));
      }
      const id = /^\/v1\/shipments\/([^/?]+)$/u.exec(url ?? "")?.[1];
      if (id && orderId.test(id)) {
        await operator(request);
        if (method === "GET") return send(response, 200, shipments.get(id));
        if (method === "POST") {
          const data = await read(request, ["method", "state", "version", "tracking"]);
          if (typeof data.method === "string" && /^[a-z][a-z0-9_-]{1,33}$/u.test(data.method) &&
              Object.keys(data).length === 1) {
            await eligible(id, data.method);
            return send(response, 200, shipments.create(id, data.method));
          }
          if (data.method === undefined && ["packed", "shipped", "delivered"].includes(data.state) &&
              Number.isSafeInteger(data.version) && data.version > 0 &&
              (data.tracking === undefined || (typeof data.tracking === "string" && /^[A-Za-z0-9 -]{4,80}$/u.test(data.tracking)))) {
            await eligible(id, shipments.get(id).method);
            return send(response, 200, shipments.transition(id, data.state, data.version, data.tracking));
          }
          throw new ShippingError(400, "Invalid shipment operation");
        }
      }
      return send(response, 404, { error: "Unknown shipping operation" });
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof ShippingError ? error.status : 503,
        { error: error instanceof ShippingError ? error.message : "Shipping is temporarily unavailable" });
    }
  });
  server.on("close", shipments.close);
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
  const port = Number(process.env.SHIPPING_PORT ?? 4332);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid SHIPPING_PORT");
  createShippingServer({
    cmsOrigin: process.env.CMS_ORIGIN, commerceOrigin: process.env.COMMERCE_ORIGIN,
    lookupBearer: process.env.COMMERCE_SHIPPING_BEARER, databasePath: process.env.SHIPPING_DB ?? "./private/shipping.sqlite",
    rates: await loadConfiguration(process.env.SHIPPING_RATES),
  }).listen(port, "127.0.0.1");
}
