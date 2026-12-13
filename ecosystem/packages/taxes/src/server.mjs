import { constants } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { open } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { compileTaxRates, hash, TaxError } from "./quotes.mjs";
import { openTaxRecords } from "./records.mjs";
import { compileStripeTax } from "./stripe.mjs";

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function send(response, status, data) {
  return response.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(data));
}

async function body(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new TaxError(415, "Expected JSON");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32_768) throw new TaxError(413, "Tax payload is too large");
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new TaxError(400, "Invalid JSON"); }
}

export function createTaxServer({ cmsOrigin, bearer, databasePath, rates, stripeTax }) {
  const cms = origin(cmsOrigin);
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(bearer ?? "")) throw new Error("Configure a tax connector bearer");
  const credential = Buffer.from(hash("Bearer " + bearer), "hex");
  if ((rates === undefined) === (stripeTax === undefined)) throw new Error("Configure exactly one tax calculator");
  const quote = stripeTax === undefined ? compileTaxRates(rates) : compileStripeTax(stripeTax);
  const store = openTaxRecords(databasePath);
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      if (headers.origin || !timingSafeEqual(credential, Buffer.from(hash(headers.authorization ?? ""), "hex"))) {
        throw new TaxError(401, "A trusted tax caller is required");
      }
      if (method === "GET" && /^\/v1\/records(?:\?|$)/u.test(url ?? "")) {
        const query = new URL(url, cms).searchParams;
        if (new Set(query.keys()).size !== query.size ||
            [...query.keys()].some(key => !["offset", "limit", "currency", "provider", "from", "until", "summary"].includes(key))) {
          throw new TaxError(400, "Unknown or repeated query filter.");
        }
        const number = key => {
          const value = query.get(key);
          if (value === null) return null;
          if (!/^\d{1,16}$/u.test(value)) throw new TaxError(400, "Invalid tax history value");
          return Number(value);
        };
        const summary = query.get("summary");
        if (summary !== null && !["true", "false"].includes(summary)) throw new TaxError(400, "Invalid tax summary flag");
        return send(response, 200, store.history(number("offset") ?? 0, {
          currency: query.get("currency"), provider: query.get("provider"), from: number("from"), until: number("until"),
          limit: number("limit") ?? 50, summary: summary === "true",
        }));
      }
      const record = /^\/v1\/records\/([^/?]+)$/u.exec(url ?? "")?.[1];
      if (method === "GET" && record && idPattern.test(record)) return send(response, 200, store.get(record));
      const plugin = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 2 * 1024 * 1024 });
      if (plugin.status !== 200 || plugin.data?.ok !== true) throw new TaxError(503, "CMS tax readiness is unavailable");
      if (!plugin.data.data.plugins?.some(item => item.status === "active" && item.manifest?.key === "taxes")) {
        throw new TaxError(404, "Taxes is inactive");
      }
      if (method === "POST" && url === "/v1/quote") return send(response, 200, await quote(await body(request)));
      if (method === "POST" && record && idPattern.test(record)) {
        const payload = await body(request);
        if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
            Object.keys(payload).length !== 2 || typeof payload.fingerprint !== "string" ||
            !/^[a-f0-9]{64}$/u.test(payload.fingerprint) || !payload.quote) {
          throw new TaxError(400, "Expected a quote and its fingerprint");
        }
        const committed = await store.commit(record, payload.quote, payload.fingerprint, quote);
        return send(response, committed.reused ? 200 : 201, committed);
      }
      return send(response, 404, { error: "Unknown tax operation" });
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof TaxError ? error.status : 503,
        { error: error instanceof TaxError ? error.message : "Tax calculation is temporarily unavailable" });
    }
  });
  server.maxConnections = 64;
  server.on("close", store.close);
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
  const port = Number(process.env.TAX_PORT ?? 4333);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid TAX_PORT");
  const mode = process.env.TAX_PROVIDER ?? "manual";
  if (!["manual", "stripe_sandbox"].includes(mode)) throw new Error("Select the manual or Stripe sandbox tax calculator");
  const calculator = mode === "manual" ? { rates: await loadConfiguration(process.env.TAX_RATES) } :
    { stripeTax: { configuration: await loadConfiguration(process.env.TAX_STRIPE_CONFIG),
      apiKey: process.env.TAX_STRIPE_TEST_API_KEY } };
  createTaxServer({ cmsOrigin: process.env.CMS_ORIGIN, bearer: process.env.TAX_BEARER,
    databasePath: process.env.TAX_DB ?? "./private/tax.sqlite", ...calculator,
  }).listen(port, "127.0.0.1");
}
