import { open } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { campaigns, credential, DonationError, donorSecret, fields, key, knownCurrencies, publicOrigin, uuid } from "./model.mjs";
import { openDonations } from "./store.mjs";
import { campaignPage, indexPage, receiptPage } from "./views.mjs";

const asset = readFileSync(new URL("./browser.mjs", import.meta.url));
const styles = readFileSync(new URL("./style.css", import.meta.url));
const digest = (value) => createHash("sha256").update(value).digest();
const jsonMime = "application/json; charset=utf-8";
const html = "text/html; charset=utf-8";

function reply(res, status, data, type = jsonMime, extra = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
  res.writeHead(status, {
    "content-type": type, "content-length": bytes.length, "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    ...(status === 413 && { connection: "close" }), ...extra,
  }).end(bytes);
}

async function readJson(body, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > limit) throw new DonationError("Request exceeds its byte limit.", 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new DonationError("Invalid UTF-8 JSON."); }
}

async function input(request, keys) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new DonationError("Send application/json.", 415);
  if (Number(request.headers["content-length"]) > 8192) throw new DonationError("Request exceeds its byte limit.", 413);
  const parsed = await readJson(request.iterator({ destroyOnReturn: false }), 8192);
  fields(parsed, keys);
  return parsed;
}

function checkoutClient(base, bearer, fetchImpl) {
  async function call(path, body) {
    try {
      const response = await fetchImpl(base + path, {
        method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: body ? { authorization: "Bearer " + bearer, "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => {});
        throw new Error("Checkout request was not accepted.");
      }
      return await readJson(response.body, 32 * 1024);
    } catch {
      throw new DonationError("Sandbox checkout is temporarily unavailable.", 503);
    }
  }

  return async (order) => {
    const ready = await call("/health");
    if (ready?.ready !== true || ready.mode !== "test" || ready.provider !== "stripe") {
      throw new DonationError("The Payments connector must be in Stripe test mode.", 503);
    }
    const result = await call(order.monthly ? "/v1/integrations/donation-checkout" : "/v1/integrations/checkout", { order_id: order.id });
    if (result?.order_id !== order.id || result.amount_minor !== order.amount_minor || result.currency !== order.currency ||
        order.monthly && result.interval !== "month") {
      throw new DonationError("The sandbox checkout total did not match the contribution.", 503);
    }
    if (!result.checkout_url) return null;
    let url;
    try { url = new URL(result.checkout_url); }
    catch { throw new DonationError("The sandbox provider returned an invalid destination.", 503); }
    if (url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
        !/^cs_test_[a-zA-Z0-9_]{6,160}$/.test(result.provider_session_id ?? "") ||
        !url.pathname.endsWith("/" + result.provider_session_id) || url.href.length > 2400) {
      throw new DonationError("The sandbox provider returned an invalid destination.", 503);
    }
    return url.href;
  };
}

export function createDonationsServer({
  siteUrl, campaignSource, databasePath, paymentsOrigin, checkoutBearer, settlementBearer, adminBearer,
  fetchImpl = fetch, now = Date.now,
}) {
  const allowedOrigin = publicOrigin(siteUrl);
  const options = campaigns(campaignSource);
  const keys = [adminBearer, checkoutBearer, settlementBearer];
  if (keys.some((token) => typeof token !== "string" || !credential.test(token)) || new Set(keys).size !== keys.length) {
    throw new Error("Configure separate checkout, settlement and operator credentials.");
  }
  const checkout = checkoutClient(publicOrigin(paymentsOrigin), checkoutBearer, fetchImpl);
  const store = openDonations(databasePath, now);
  const adminKey = digest("Bearer " + adminBearer);
  const settlementKey = digest("Bearer " + settlementBearer);
  const limits = new Map();
  let stopped;

  function limited(ip) {
    const time = now();
    while (limits.size && limits.values().next().value.until <= time) limits.delete(limits.keys().next().value);
    const bucket = limits.get(ip) ?? { count: 0, until: time + 60_000 };
    if (!limits.has(ip) && limits.size >= 2048 || ++bucket.count > 15) return true;
    limits.set(ip, bucket);
    return false;
  }
  function publicCampaign(plan) {
    const progress = store.totals(plan.key, plan.currency);
    return { ...plan, confirmed_minor: progress.total_minor, confirmed_count: progress.count, mode: "test" };
  }
  function privateContribution(row) {
    const monthly = store.monthly(row.id);
    const invoices = monthly ? store.invoices(row.id) : [];
    return {
      contribution_id: row.id, status: invoices.length ? "paid" : store.status(row), campaign: row.campaign, purpose: row.purpose,
      amount_minor: row.amount_minor, currency: row.currency, donor_name: row.donor_name, confirmed_at: row.paid_at,
      ...(monthly && { interval: "month", invoices }),
      mode: "test",
    };
  }
  function order(row) {
    return { order_id: row.id, status: store.status(row), total_minor: row.amount_minor, currency: row.currency,
      ...(store.monthly(row.id) && { interval: "month" }) };
  }

  async function handle(req, res) {
    const target = req.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\") || target.length > 2048) {
      throw new DonationError("Invalid request path.");
    }
    const { pathname, searchParams } = new URL(target, allowedOrigin);
    const { method } = req;
    if (method === "GET") {
      if (pathname === "/health") { store.summary(); return reply(res, 200, { ready: true, mode: "test" }); }
      if (pathname === "/assets/donations.mjs") return reply(res, 200, asset, "text/javascript; charset=utf-8");
      if (pathname === "/assets/donations.css") return reply(res, 200, styles, "text/css; charset=utf-8");
      if (pathname === "/checkout/return" || pathname === "/receipt") return reply(res, 200, receiptPage, html);
      if (pathname === "/" || pathname === "/campaigns") return reply(res, 200, indexPage([...options.values()].map(publicCampaign)), html);
      if (pathname === "/v1/campaigns") return reply(res, 200, { items: [...options.values()].map(publicCampaign) });
    }
    const route = /^(\/v1)?\/campaigns\/([a-z][a-z0-9_-]{1,63})(\/contribute)?$/.exec(pathname);
    if (route) {
      const plan = options.get(route[2]);
      if (!plan) throw new DonationError("Campaign not found.", 404);
      if (method === "GET" && !route[3]) {
        const body = publicCampaign(plan);
        return route[1] ? reply(res, 200, body) : reply(res, 200, campaignPage(body), html);
      }
      if (method === "POST" && route[1] && route[3]) {
        if (req.headers.origin && req.headers.origin !== allowedOrigin) throw new DonationError("Origin is not allowed.", 403);
        if (limited(req.socket.remoteAddress ?? "unknown")) return reply(res, 429, { error: "Please wait before trying again." }, undefined, { "retry-after": "60" });
        const data = await input(req, ["request_id", "receipt_secret", "amount_minor", "donor_name", "website", "interval"]);
        const monthly = data.interval === "month";
        if (typeof data.request_id !== "string" || !uuid.test(data.request_id) ||
            typeof data.receipt_secret !== "string" || !donorSecret.test(data.receipt_secret) ||
            !Number.isSafeInteger(data.amount_minor) || data.amount_minor < plan.minimum_minor || data.amount_minor > plan.maximum_minor ||
            data.interval !== undefined && (!monthly || data.amount_minor !== plan.monthly_minor) ||
            typeof data.donor_name !== "string" || data.donor_name.length > 80 || data.donor_name.includes("\0") ||
            typeof data.website !== "string" || data.website.length > 180) {
          throw new DonationError("Enter a valid contribution amount and privacy details.");
        }
        if (data.website) return reply(res, 202, { accepted: true });
        if (!plan.accepting && !store.get(data.request_id)) throw new DonationError("This campaign is closed.", 409);
        const contribution = store.hold({
          id: data.request_id, campaign: plan.key, purpose: plan.purpose, donor_name: data.donor_name.trim(),
          amount_minor: data.amount_minor, currency: plan.currency, secret_hash: digest(data.receipt_secret).toString("hex"), monthly,
        });
        const url = store.status(contribution) === "held" && (!monthly || !store.invoices(contribution.id).length) ?
          await checkout({ ...contribution, monthly }) : null;
        return reply(res, 200, { ...privateContribution(store.get(contribution.id)), ...(url && { checkout_url: url }) });
      }
    }
    const authorization = req.headers.authorization ?? "";
    const receipt = /^\/v1\/contributions\/([a-f0-9-]{36})$/.exec(pathname);
    if (method === "GET" && receipt && uuid.test(receipt[1])) {
      const row = store.get(receipt[1]);
      const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      if (!row || !donorSecret.test(token) || !timingSafeEqual(digest(token), Buffer.from(row.secret_hash, "hex"))) {
        throw new DonationError("Contribution not found.", 404);
      }
      return reply(res, 200, privateContribution(row));
    }
    const admin = pathname.startsWith("/v1/admin/");
    if (!admin && !pathname.startsWith("/v1/integrations/")) throw new DonationError("Route not found.", 404);
    if (req.headers.origin || !timingSafeEqual(digest(authorization), admin ? adminKey : settlementKey)) {
      throw new DonationError("A trusted service bearer is required.", 401);
    }
    if (method === "GET" && pathname === "/v1/admin/summary") return reply(res, 200, { campaigns: options.size, ...store.summary() });
    if (method === "GET" && pathname === "/v1/admin/contributions") {
      const filters = ["offset", "campaign", "from", "until", "currency", "interval", "state", "view"];
      const supplied = [...searchParams.keys()];
      if (new Set(supplied).size !== supplied.length || supplied.some(name => !filters.includes(name))) {
        throw new DonationError("Use each supported history filter at most once.");
      }
      const rawOffset = searchParams.get("offset") ?? "0";
      const offset = Number(rawOffset);
      if (!/^\d{1,5}$/u.test(rawOffset) || offset > 10_000 || offset % 25) throw new DonationError("Use a valid history offset.");
      const campaign = searchParams.get("campaign");
      if (campaign !== null && !key.test(campaign)) throw new DonationError("Use a valid campaign key.");
      const timestamp = name => {
        const raw = searchParams.get(name);
        if (raw === null) return null;
        if (!/^\d{1,16}$/u.test(raw) || !Number.isSafeInteger(Number(raw))) throw new DonationError("Use epoch-millisecond history times.");
        return Number(raw);
      };
      const from = timestamp("from");
      const until = timestamp("until");
      const currency = searchParams.get("currency");
      const interval = searchParams.get("interval");
      const state = searchParams.get("state");
      const projection = searchParams.get("view");
      if ((from !== null && until !== null && from >= until) || (currency !== null && !knownCurrencies.has(currency)) ||
          (interval !== null && !["once", "month"].includes(interval)) ||
          (state !== null && !["held", "expired", "paid", "payment_review"].includes(state)) ||
          (projection !== null && projection !== "ledger")) throw new DonationError("Invalid contribution history filter.");
      const history = store.history(offset, { campaign, currency, from, until, interval, state });
      const items = history.rows.map(row => projection === "ledger" ? {
        contribution_id: row.id, campaign: row.campaign, currency: row.currency, amount_minor: row.amount_minor,
        state: row.current_state, interval: row.recurring ? "month" : "once", created_at: row.created_at,
      } : privateContribution(row));
      return reply(res, 200, { items, offset, next_offset: history.next_offset, ...(history.truncated && { truncated: true }) });
    }
    const reference = /^\/v1\/integrations\/orders\/([a-f0-9-]{36})$/.exec(pathname);
    if (method === "GET" && reference && uuid.test(reference[1])) {
      const row = store.get(reference[1]);
      if (!row) throw new DonationError("Contribution not found.", 404);
      return reply(res, 200, order(row));
    }
    if (method === "POST" && pathname === "/v1/integrations/payments") {
      const event = await input(req, ["order_id", "event_id", "amount_minor", "currency", "status"]);
      if (typeof event.order_id !== "string" || !uuid.test(event.order_id) ||
          typeof event.event_id !== "string" || !uuid.test(event.event_id) ||
          !Number.isSafeInteger(event.amount_minor) || event.amount_minor < 1) throw new DonationError("Invalid settlement receipt.");
      return reply(res, 200, order(store.settle(event)));
    }
    if (method === "POST" && pathname === "/v1/integrations/donation-invoices") {
      const event = await input(req, ["order_id", "invoice_id", "payment_intent", "period_start", "period_end", "paid_at",
        "amount_minor", "currency", "interval"]);
      if (!uuid.test(event.order_id ?? "") || !/^in_[A-Za-z0-9_]{5,160}$/.test(event.invoice_id ?? "") ||
          !/^pi_[A-Za-z0-9_]{6,160}$/.test(event.payment_intent ?? "") || event.interval !== "month" ||
          ![event.period_start, event.period_end, event.paid_at, event.amount_minor].every(Number.isSafeInteger) ||
          event.period_start < 0 || event.period_end - event.period_start < 28 * 86400 ||
          event.period_end - event.period_start > 31 * 86400 || event.paid_at < event.period_start ||
          event.paid_at > 10_000_000_000 || event.amount_minor < 1) throw new DonationError("Invalid confirmed billing invoice.");
      return reply(res, 200, store.settleInvoice(event));
    }
    throw new DonationError("Route not found.", 404);
  }

  const server = createServer({ requestTimeout: 12_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (req, res) => {
    void handle(req, res).catch((error) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      const known = error instanceof DonationError;
      reply(res, known ? error.status : 500, { error: known ? error.message : "The contribution request failed." });
    });
  });
  server.maxConnections = 128;
  return { server, close: () => stopped ??= new Promise((done) => server.close(done)).then(() => store.close()) };
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length;
      if (size > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createDonationsServer({
    siteUrl: process.env.DONATIONS_ORIGIN ?? "http://127.0.0.1:4338",
    campaignSource: await loadConfiguration(process.env.DONATIONS_CAMPAIGNS_FILE ?? "fixtures/campaigns.json"),
    databasePath: process.env.DONATIONS_DB_PATH ?? ".data/donations.sqlite",
    paymentsOrigin: process.env.DONATIONS_PAYMENTS_ORIGIN ?? "http://127.0.0.1:4336",
    checkoutBearer: process.env.DONATIONS_CHECKOUT_BEARER, settlementBearer: process.env.DONATIONS_SETTLEMENT_BEARER,
    adminBearer: process.env.DONATIONS_ADMIN_BEARER,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.DONATIONS_PORT ?? 4338), process.env.DONATIONS_HOST ?? "127.0.0.1", () => {
    console.log("Sandbox Donations is listening on port " + app.server.address().port);
  });
}
