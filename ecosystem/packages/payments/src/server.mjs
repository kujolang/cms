import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { PaymentError, secret, shape } from "./contracts.mjs";
import { commerceBridge, paymentService } from "./service.mjs";
import { openPayments } from "./store.mjs";
import { stripeTestProvider } from "./stripe.mjs";
import { recurringDonations } from "./recurring.mjs";

const hash = (value) => createHash("sha256").update(value).digest();
const returnPage = "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content=\"width=device-width, initial-scale=1\"><title>Checkout status</title><main><h1>Checkout closed</h1><p>Your order updates when Stripe confirms its payment status.</p></main></html>";

function reply(response, status, value, html = false) {
  const bytes = Buffer.from(html ? value : JSON.stringify(value));
  response.writeHead(status, {
    "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    "content-length": bytes.length, "cache-control": "no-store", "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    ...(status === 401 && { "www-authenticate": "Bearer" }),
    ...(status === 413 && { connection: "close" }),
  }).end(bytes);
}

async function body(request, limit) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new PaymentError("Send application/json.", 415);
  }
  if (Number(request.headers["content-length"]) > limit) throw new PaymentError("Request too large.", 413);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new PaymentError("Request too large.", 413);
    chunks.push(chunk);
  }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)); }
  catch { throw new PaymentError("Send valid UTF-8 JSON."); }
}

async function json(request, fields) {
  const raw = await body(request, 8192);
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw new PaymentError("Send valid JSON."); }
  shape(parsed, fields);
  return parsed;
}

export function createPaymentsServer({
  siteUrl, stripeKey, webhookSecret, commerceOrigin, commerceBearer, integrationBearer, adminBearer,
  databasePath, stripeFetch = fetch, commerceFetch = fetch, now = Date.now, acceptRecurringDonations = false,
}) {
  const credentials = [commerceBearer, integrationBearer, adminBearer];
  if (credentials.some((credential) => typeof credential !== "string" || !secret.test(credential)) ||
      new Set(credentials).size !== credentials.length) {
    throw new Error("Configure three separate private operator and Commerce integration credentials.");
  }
  const stripe = stripeTestProvider({ key: stripeKey, webhookSecret, siteUrl, fetchImpl: stripeFetch });
  const commerce = commerceBridge({ baseUrl: commerceOrigin, bearer: commerceBearer, fetchImpl: commerceFetch });
  const store = openPayments(databasePath, acceptRecurringDonations);
  const service = paymentService(store, stripe, commerce, now);
  const recurring = store.recurring && recurringDonations(store.recurring, stripe, commerce, now);
  const management = hash("Bearer " + adminBearer);
  const integration = hash("Bearer " + integrationBearer);

  async function handle(request, response) {
    const rawPath = request.url ?? "";
    if (!rawPath.startsWith("/") || rawPath.startsWith("//") || rawPath.includes("\\") || rawPath.length > 2048) {
      throw new PaymentError("Invalid request path.");
    }
    const { pathname, searchParams } = new URL(rawPath, "http://127.0.0.1");
    const { method } = request;
    if (method === "GET" && pathname === "/health") {
      store.summary();
      return reply(response, 200, { ready: true, provider: "stripe", mode: "test" });
    }
    if (method === "GET" && pathname === "/checkout/return") return reply(response, 200, returnPage, true);
    if (method === "POST" && pathname === "/webhooks/stripe") {
      return reply(response, 200, await service.webhook(await body(request, 128 * 1024), request.headers["stripe-signature"], recurring));
    }
    const isAdmin = pathname.startsWith("/v1/admin/");
    if (!isAdmin && !pathname.startsWith("/v1/integrations/")) throw new PaymentError("Route not found.", 404);
    if (request.headers.origin || !timingSafeEqual(hash(request.headers.authorization ?? ""), isAdmin ? management : integration)) {
      throw new PaymentError("Trusted service credentials required.", 401);
    }
    if (method === "GET" && pathname === "/v1/admin/summary") return reply(response, 200, store.summary());
    if (method === "GET" && pathname === "/v1/admin/reconciliation") {
      const params = Object.fromEntries(searchParams);
      const { offset = "0", kind = null, order_id: orderId = null, delivery = null, order = "oldest" } = params;
      const before = params.before === undefined ? null : Date.parse(params.before);
      if (searchParams.size !== Object.keys(params).length ||
          Object.keys(params).some(key => !["offset", "kind", "order_id", "delivery", "order", "before"].includes(key)) ||
          !/^(0|[1-9][0-9]{0,14})$/u.test(offset) ||
          (kind !== null && !["payment", "refund"].includes(kind)) || (orderId !== null && !/^[A-Za-z0-9_-]{2,80}$/u.test(orderId)) ||
          (delivery !== null && !["pending", "payment_review"].includes(delivery)) || !["oldest", "latest"].includes(order) ||
          (before !== null && (!Number.isFinite(before) || new Date(before).toISOString() !== params.before))) {
        throw new PaymentError("Use supported reconciliation filters and a valid offset.", 400);
      }
      const items = store.reconciliation({ offset: Number(offset), kind, orderId, delivery, before, latest: order === "latest" });
      return reply(response, 200, { items: items.slice(0, 25), next_offset: items.length === 26 ? Number(offset) + 25 : null });
    }
    const status = /^\/v1\/integrations\/orders\/([A-Za-z0-9_-]{2,80})$/.exec(pathname);
    if (method === "GET" && status) return reply(response, 200, service.status(status[1]));
    if (method === "POST" && pathname === "/v1/integrations/checkout") {
      return reply(response, 200, await service.checkout((await json(request, ["order_id"])).order_id));
    }
    if (recurring && method === "POST" && pathname === "/v1/integrations/donation-checkout") {
      return reply(response, 200, await recurring.checkout((await json(request, ["order_id"])).order_id));
    }
    if (recurring && method === "POST" && pathname === "/v1/admin/reconcile-donation-invoice") {
      return reply(response, 200, await recurring.reconcile((await json(request, ["invoice_id"])).invoice_id));
    }
    if (method === "POST" && pathname === "/v1/admin/compare") {
      return reply(response, 200, await service.compare((await json(request, ["order_id"])).order_id));
    }
    if (method === "POST" && pathname === "/v1/admin/reconcile") {
      return reply(response, 200, await service.reconcile((await json(request, ["order_id"])).order_id));
    }
    if (method === "POST" && pathname === "/v1/admin/refunds") {
      return reply(response, 200, await service.refund(await json(request, ["order_id", "request_id", "amount_minor"])));
    }
    if (method === "POST" && pathname === "/v1/admin/reconcile-refund") {
      return reply(response, 200, await service.reconcileRefund((await json(request, ["request_id"])).request_id));
    }
    throw new PaymentError("Route not found.", 404);
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
    void handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      reply(response, error instanceof PaymentError ? error.status : 500, {
        error: error instanceof PaymentError ? error.message : "Payment service could not complete the request.",
      });
    });
  });
  server.maxConnections = 128;
  let closed;
  return { server, close: () => closed ??= new Promise((done) => server.close(done)).then(() => store.close()) };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createPaymentsServer({
    siteUrl: process.env.PAYMENTS_SITE_URL,
    stripeKey: process.env.STRIPE_SECRET_KEY, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    commerceOrigin: process.env.PAYMENTS_COMMERCE_ORIGIN, commerceBearer: process.env.PAYMENTS_COMMERCE_BEARER,
    integrationBearer: process.env.PAYMENTS_INTEGRATION_BEARER, adminBearer: process.env.PAYMENTS_ADMIN_BEARER,
    databasePath: process.env.PAYMENTS_DB_PATH ?? ".data/payments.sqlite",
    acceptRecurringDonations: process.env.PAYMENTS_RECURRING_DONATIONS === "true",
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.PAYMENTS_PORT ?? 4336), process.env.PAYMENTS_HOST ?? "127.0.0.1", () => {
    console.log("Stripe test-mode Payments is listening on port " + app.server.address().port);
  });
}
