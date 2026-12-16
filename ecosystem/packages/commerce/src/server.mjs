import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { CheckoutError, fields, key, orderRequest, parseProduct, uuid } from "./catalog.mjs";
import { ordersStore } from "./orders.mjs";
import { createPricing } from "./pricing.mjs";

function origin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (value !== url.origin || (url.protocol !== "https:" && !loopback)) throw new Error("Configure a trusted CMS origin");
  return url.origin;
}

async function readJson(message, limit) {
  if (!message) throw new CheckoutError(400, "Expected JSON");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for await (const chunk of (message.iterator?.({ destroyOnReturn: false }) ?? message)) {
    size += chunk.length;
    if (size > limit) throw new CheckoutError(413, "Commerce payload is too large");
    try { text += decoder.decode(chunk, { stream: true }); }
    catch { throw new CheckoutError(400, "Expected JSON"); }
  }
  try { return JSON.parse(text + decoder.decode()); }
  catch { throw new CheckoutError(400, "Expected JSON"); }
}

function reply(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(status === 413 ? { Connection: "close" } : {}),
  }).end(JSON.stringify(value));
}

const digest = value => createHash("sha256").update(value).digest();

export function createCommerceServer({ cmsOrigin, databasePath, paymentsBearer, shippingBearer, affiliateBearer, fulfillment, requireDestination = process.env.NODE_ENV === "production", pricing: pricingConfiguration, now }) {
  const cmsBase = origin(cmsOrigin);
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(paymentsBearer ?? "")) throw new Error("Configure a separate payments bearer");
  const paymentCredential = digest("Bearer " + paymentsBearer);
  if (shippingBearer !== undefined && (!/^[A-Za-z0-9_-]{32,128}$/u.test(shippingBearer) || shippingBearer === paymentsBearer)) {
    throw new Error("Configure an independent shipping order lookup bearer");
  }
  const shippingCredential = shippingBearer && digest("Bearer " + shippingBearer);
  if (affiliateBearer !== undefined && (!/^[A-Za-z0-9_-]{32,128}$/u.test(affiliateBearer) ||
      [paymentsBearer, shippingBearer].includes(affiliateBearer))) throw new Error("Configure an independent affiliate lookup bearer");
  const affiliateCredential = affiliateBearer && digest("Bearer " + affiliateBearer);
  const addressOrigin = fulfillment && origin(fulfillment.origin);
  if (fulfillment && (!/^[A-Za-z0-9_-]{32,128}$/u.test(fulfillment.bearer ?? "") ||
      [paymentsBearer, shippingBearer, affiliateBearer, pricingConfiguration?.taxesBearer,
        pricingConfiguration?.discountsBearer].includes(fulfillment.bearer))) {
    throw new Error("Use an independent fulfillment credential");
  }
  const store = ordersStore(databasePath, now);
  const pricing = pricingConfiguration && createPricing(pricingConfiguration);
  const cms = async (path, session) => {
    try {
      const response = await fetch(cmsBase + path, {
        headers: session ? { "x-cms-session": session } : undefined,
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if ([401, 403, 404].includes(response.status)) throw new CheckoutError(response.status, "CMS record is unavailable");
        throw new Error("CMS request failed");
      }
      const result = await readJson(response.body, 2 * 1024 * 1024);
      if (result.ok === true) return result.data;
    } catch (error) {
      if (error instanceof CheckoutError && [401, 403, 404].includes(error.status)) throw error;
    }
    throw new CheckoutError(503, "CMS is temporarily unavailable");
  };
  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some(plugin => plugin.status === "active" && plugin.manifest?.key === "commerce")) {
      throw new CheckoutError(404, "Commerce is inactive");
    }
  }
  async function product(slug) {
    const value = parseProduct(await cms("/v1/entries/by-slug/product/" + slug));
    if (!value) throw new CheckoutError(404, "Product is unavailable");
    return value;
  }
  function orderResult(order) {
    return { order_id: order.id, status: order.state, total_minor: order.total_minor, currency: order.currency };
  }

  async function verifyDestination(cart, actor, items) {
    if (!items.some(item => item.kind === "physical")) return;
    if (!addressOrigin) {
      if (requireDestination) throw new CheckoutError(503, "Physical checkout requires a fulfillment service");
      return;
    }
    let receipt;
    try {
      const result = await fetch(addressOrigin + "/v1/destinations/" + cart.request_id, {
        headers: { Authorization:"Bearer " + fulfillment.bearer }, credentials:"omit",
        redirect:"error", signal:AbortSignal.timeout(4000),
      });
      if (result.status !== 200) {
        await result.body?.cancel();
        if (result.status !== 404) throw new Error("Destination unavailable");
      } else receipt = await readJson(result.body,2048);
    } catch { throw new CheckoutError(503, "Unable to verify fulfillment destination"); }
    if (receipt?.verified !== true || receipt.order_id !== cart.request_id || receipt.buyer_id !== actor.id ||
        !Number.isSafeInteger(receipt.expires_at) || receipt.expires_at <= (now ?? Date.now)() ||
        (cart.checkout && (receipt.country !== cart.checkout.country || (receipt.region ?? "") !== (cart.checkout.region ?? "")))) {
      throw new CheckoutError(409, "Confirm the delivery address before checkout");
    }
  }
  async function selections(cart) {
    const products = new Map();
    const slugs = [...new Set(cart.items.map(item => item.product))];
    for (let index = 0; index < slugs.length; index += 4) {
      await Promise.all(slugs.slice(index,index+4).map(async slug => products.set(slug,await product(slug))));
    }
    return cart.items.map(item => {
      const current = products.get(item.product);
      const variant = current.variants.find(value => value.sku === item.sku);
      if (!variant) throw new CheckoutError(404, "Product variant is unavailable");
      return { ...item, ...variant, currency: current.currency, kind: current.kind };
    });
  }
  function publicQuote(plan) {
    const { currency, subtotal_minor, discount_minor, shipment, tax_minor, total_minor } = plan;
    return { currency, subtotal_minor, discount_minor, shipment, tax_minor, total_minor, quote: digest(JSON.stringify(plan)).toString("hex") };
  }
  function simpleQuote(items) {
    const currency = items[0].currency;
    if (items.some(item => item.currency !== currency)) throw new CheckoutError(400, "Use one currency per order");
    const total = items.reduce((sum, item) => sum + item.price_minor * item.quantity, 0);
    return { currency, subtotal_minor: total, discount_minor: 0, shipment: null, tax_minor: 0,
      total_minor: total, quote: digest(JSON.stringify(items)).toString("hex") };
  }
  async function confirm(order) {
    if (order.state !== "pricing_pending") return order;
    if (!pricing) throw new CheckoutError(503, "This order needs its original checkout services");
    const plan = store.pendingPricing(order.id);
    if (!plan) return store.order(order.id);
    try { return store.confirmPricing(order.id, await pricing.finalize(order.id, plan)); }
    catch (error) {
      if (error instanceof CheckoutError && error.status === 409) store.failPricing(order.id);
      throw error;
    }
  }

  const server = createServer({ requestTimeout: 12_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1000) {
        throw new CheckoutError(400, "Invalid request URL");
      }
      const { pathname, searchParams } = new URL(request.url, cmsBase);
      const method = request.method;
      if (method === "GET" && pathname === "/health") return reply(response, 200, { ready: true });
      if (method === "GET" && pathname === "/v1/products") {
        await active();
        const rawOffset = searchParams.get("offset") ?? "0";
        if (!/^\d{1,4}$/u.test(rawOffset) || searchParams.size > Number(searchParams.has("offset"))) {
          throw new CheckoutError(400, "Invalid catalog offset");
        }
        const offset = Number(rawOffset);
        const page = await cms("/v1/entries?status=published&content_type=product&limit=30&offset=" + offset);
        if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0 ||
            page.items.length !== Math.min(30, Math.max(0, page.total - offset))) {
          throw new CheckoutError(503, "Invalid CMS product page");
        }
        const end = offset + page.items.length;
        return reply(response, 200, { products: page.items.map(parseProduct).filter(Boolean), offset, total: page.total,
          next_offset: end < page.total && end <= 9999 ? end : null,
          ...(end < page.total && end > 9999 && { truncated: true }),
        });
      }
      const slug = pathname.match(/^\/v1\/products\/([^/]+)$/u)?.[1];
      if (method === "GET" && slug && key.test(slug)) {
        await active();
        return reply(response, 200, await product(slug));
      }
      if (request.headers.origin) throw new CheckoutError(403, "Use a trusted server or CLI");
      const credential = request.headers.authorization ?? "";
      const fulfillment = pathname.match(/^\/v1\/integrations\/fulfillment\/([^/]+)$/u)?.[1];
      if (method === "GET" && fulfillment && uuid.test(fulfillment)) {
        if (!shippingCredential || !timingSafeEqual(digest(credential), shippingCredential)) {
          throw new CheckoutError(401, "A shipping lookup bearer is required");
        }
        return reply(response, 200, store.fulfillment(fulfillment));
      }
      const affiliate = pathname.match(/^\/v1\/integrations\/affiliates\/([^/]+)$/u)?.[1];
      if (method === "GET" && affiliate && uuid.test(affiliate)) {
        if (!affiliateCredential || !timingSafeEqual(digest(credential), affiliateCredential)) {
          throw new CheckoutError(401, "An affiliate lookup bearer is required");
        }
        const order = store.order(affiliate);
        const eligible = order.pricing ? order.pricing.subtotal_minor - order.pricing.discount_minor : order.total_minor;
        return reply(response, 200, { order_id: order.id, status: order.state, currency: order.currency,
          eligible_minor: eligible, placed: order.placed, total_minor: order.total_minor, refunded_minor: order.refunded_minor });
      }
      if (pathname.startsWith("/v1/integrations/")) {
        if (!timingSafeEqual(digest(credential), paymentCredential)) throw new CheckoutError(401, "A payments bearer is required");
        const id = pathname.match(/^\/v1\/integrations\/orders\/([^/]+)$/u)?.[1];
        if (method === "GET" && id && uuid.test(id)) return reply(response, 200, orderResult(store.order(id)));
        if (method === "POST" && pathname === "/v1/integrations/refunds") {
          const receipt = await readJson(request, 8192);
          fields(receipt, ["refund_id", "provider_refund_id", "order_id", "amount_minor", "currency", "status"]);
          if (typeof receipt.refund_id !== "string" || !uuid.test(receipt.refund_id) ||
              typeof receipt.order_id !== "string" || !uuid.test(receipt.order_id) ||
              typeof receipt.provider_refund_id !== "string" || !/^re_[A-Za-z0-9_]{6,160}$/u.test(receipt.provider_refund_id) ||
              !Number.isSafeInteger(receipt.amount_minor) || receipt.amount_minor < 1 ||
              typeof receipt.currency !== "string" || !/^[A-Z]{3}$/u.test(receipt.currency) || receipt.status !== "succeeded") {
            throw new CheckoutError(400, "Invalid verified refund receipt");
          }
          const order = store.recordRefund(receipt);
          return reply(response, 200, { order_id: order.id, refund_id: receipt.refund_id, currency: order.currency,
            refunded_minor: order.refunded_minor, total_minor: order.total_minor });
        }
        if (method === "POST" && pathname === "/v1/integrations/payments") {
          const value = await readJson(request, 8192);
          fields(value, ["event_id", "order_id", "amount_minor", "currency", "status"]);
          if (typeof value.event_id !== "string" || !/^[A-Za-z0-9_-]{6,160}$/u.test(value.event_id) ||
              typeof value.order_id !== "string" || !uuid.test(value.order_id) ||
              !Number.isSafeInteger(value.amount_minor) || value.amount_minor < 1 ||
              typeof value.currency !== "string" || !/^[A-Z]{3}$/u.test(value.currency) || value.status !== "paid") {
            throw new CheckoutError(400, "Invalid payment receipt");
          }
          const { event_id, order_id, amount_minor, currency, status } = value;
          return reply(response, 200, orderResult(store.settle({ event_id, order_id, amount_minor, currency, status })));
        }
        throw new CheckoutError(404, "Unknown payment operation");
      }
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(credential)?.[1];
      if (!session) throw new CheckoutError(401, "A CMS user session is required");
      const identity = await cms("/v1/auth/me", session);
      const actor = identity.user;
      if (identity.authenticated !== true || actor?.status !== "active" || !Number.isSafeInteger(actor.id)) {
        throw new CheckoutError(401, "CMS session is inactive");
      }
      if (["GET", "POST"].includes(method) && pathname === "/v1/admin/stock") {
        await active();
        if (!actor.permissions?.some(permission => ["*", "admin.*", "admin.settings"].includes(permission))) {
          throw new CheckoutError(403, "Stock management permission is required");
        }
        if (method === "GET") {
          const sku = searchParams.get("sku");
          if (sku !== null) {
            if (!key.test(sku) || searchParams.size !== 1) throw new CheckoutError(400, "Select one valid inventory SKU");
            store.reconcileStock({ skus: [sku] });
            const inventory = store.stock(sku);
            if (!inventory) throw new CheckoutError(404, "Stock record not found");
            return reply(response, 200, inventory);
          }
          const params = Object.fromEntries(searchParams);
          const { prefix = null, maximum = null, order = "sku", offset = "0" } = params;
          if (Object.keys(params).length !== searchParams.size ||
              Object.keys(params).some(key => !["prefix", "maximum", "order", "offset"].includes(key)) ||
              (prefix !== null && !key.test(prefix)) || (maximum !== null && !/^(0|[1-9][0-9]{0,6}|10000000)$/u.test(maximum)) ||
              !["sku", "low_first"].includes(order) || !/^(0|[1-9][0-9]{0,14})$/u.test(offset)) {
            throw new CheckoutError(400, "Invalid inventory list filters");
          }
          store.reconcileStock({ prefix });
          return reply(response, 200, store.listStock({
            prefix, maximum: maximum === null ? null : Number(maximum), lowFirst: order === "low_first", offset: Number(offset),
          }));
        }
        const value = await readJson(request, 8192);
        fields(value, ["sku", "available", "version"]);
        if (typeof value.sku !== "string" || !key.test(value.sku) || !Number.isSafeInteger(value.available) ||
            value.available < 0 || value.available > 10_000_000 || !Number.isSafeInteger(value.version) || value.version < 0) {
          throw new CheckoutError(400, "Invalid inventory edit");
        }
        store.reconcileStock({ skus: [value.sku] });
        return reply(response, 200, store.setStock(value.sku, value.available, value.version));
      }
      if (method === "POST" && ["/v1/orders", "/v1/orders/quote"].includes(pathname)) {
        await active();
        const cart = orderRequest(await readJson(request, 16_384));
        if (Boolean(cart.checkout) !== Boolean(pricing)) throw new CheckoutError(400, "Checkout inputs must match the store configuration");
        if (pathname === "/v1/orders/quote") {
          const items = await selections(cart);
          return reply(response, 200, pricing ? publicQuote(await pricing.plan(cart, items)) : simpleQuote(items));
        }
        const previous = store.replay(cart, actor.id);
        if (previous) return reply(response, 200, { ...await confirm(previous), reused: true });
        const items = await selections(cart);
        const plan = pricing && await pricing.plan(cart, items);
        if ((plan && publicQuote(plan).quote !== cart.checkout.quote) ||
            (!plan && cart.quote && simpleQuote(items).quote !== cart.quote)) throw new CheckoutError(409, "Review the current order quote");
        await verifyDestination(cart,actor,items);
        store.reconcileStock({ skus: items.map(item => item.sku) });
        const result = store.create(cart, actor.id, items, plan);
        return reply(response, result.reused ? 200 : 201, { ...await confirm(result), reused: result.reused });
      }
      if (pathname === "/v1/orders" && method === "GET") {
        const offset = searchParams.get("offset") ?? "0";
        if (!/^\d{1,4}$/u.test(offset) || searchParams.size > Number(searchParams.has("offset"))) {
          throw new CheckoutError(400, "Invalid history offset");
        }
        return reply(response, 200, store.historyPage(actor.id, Number(offset)));
      }
      const order = pathname.match(/^\/v1\/orders\/([^/]+)(\/cancel)?$/u);
      if (order && uuid.test(order[1])) {
        if (method === "GET" && !order[2]) return reply(response, 200, store.order(order[1], actor.id));
        if (method === "POST" && order[2]) return reply(response, 200, store.cancel(order[1], actor.id));
      }
      throw new CheckoutError(404, "Unknown commerce operation");
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof CheckoutError) return reply(response, error.status, { error: error.message });
      reply(response, 503, { error: "Commerce is temporarily unavailable" });
    }
  });
  const expiry = setInterval(() => {
    try { store.expire(); } catch { process.stderr.write("Commerce expiry will retry\n"); }
  }, 30000).unref();
  server.on("close", () => { clearInterval(expiry); store.close(); });
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.COMMERCE_PORT ?? 4291);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid COMMERCE_PORT");
  createCommerceServer({
    cmsOrigin: process.env.CMS_ORIGIN,
    databasePath: process.env.COMMERCE_DB ?? "./private/commerce.sqlite",
    paymentsBearer: process.env.COMMERCE_PAYMENTS_BEARER, shippingBearer: process.env.COMMERCE_SHIPPING_BEARER,
    affiliateBearer: process.env.COMMERCE_AFFILIATES_BEARER,
    fulfillment: process.env.COMMERCE_FULFILLMENT_ORIGIN || process.env.COMMERCE_FULFILLMENT_BEARER
      ? { origin:process.env.COMMERCE_FULFILLMENT_ORIGIN,bearer:process.env.COMMERCE_FULFILLMENT_BEARER } : undefined,
    pricing: process.env.COMMERCE_ADVANCED_PRICING === "true" ? {
      shippingOrigin: process.env.SHIPPING_ORIGIN, taxesOrigin: process.env.TAX_ORIGIN,
      discountsOrigin: process.env.DISCOUNTS_ORIGIN, taxesBearer: process.env.TAX_BEARER,
      discountsBearer: process.env.DISCOUNTS_INTEGRATION_BEARER, shippingTaxCode: process.env.SHIPPING_TAX_CODE,
    } : undefined,
  }).listen(port, "127.0.0.1");
}
