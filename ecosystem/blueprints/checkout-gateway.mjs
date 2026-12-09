import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createSiteGateway } from "./site-gateway.mjs";

const script = readFileSync(new URL("./checkout-browser.mjs", import.meta.url));
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Checkout</title><script type="module" src="/assets/checkout-browser.mjs"></script>
<main data-checkout-mode="advanced"><h1>Checkout</h1><p>Sandbox checkout. Sign in through this site's account service before ordering.</p>
<p><a href="/cart">Back to your bag</a></p><form id="checkout">
<p data-advanced><label>Country code <input name="country" value="US" maxlength="2" required></label>
<label>Region code <input name="region" maxlength="6"></label>
<label>Shipping method <input name="method" value="ground" maxlength="64" required></label></p>
<p data-advanced><label>Coupon <input name="coupon" maxlength="40"></label></p>
<button type="submit">Review total</button> <button type="button" id="purchase" disabled>Continue to test payment</button>
</form><output id="summary" aria-live="polite"></output></main></html>`;
const stages = new Set(["/checkout/quote", "/checkout/order"]);
const orderId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const productKey = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const sessionToken = /^cms_session_[a-f0-9]{64}$/u;
const html = "text/html; charset=utf-8";
const orderRoot = "/checkout/orders";
const states = new Map([["held", "Awaiting confirmed payment"], ["pricing_pending", "Order total pending"],
  ["paid", "Payment recorded"], ["cancelled", "Cancelled or expired"], ["payment_review", "Payment under review"]]);
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function origin(value) {
  const url = new URL(value);
  if (value !== url.origin || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) throw new Error("Configure a trusted checkout origin");
  return url.origin;
}

async function body(request) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 16_384) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { return null; }
}
async function call(base, path, input, credential) {
  const response = await fetch(base + path, { method: input === undefined ? "GET" : "POST", signal: AbortSignal.timeout(15000),
    redirect: "error", credentials: "omit", cache: "no-store",
    headers: { Accept: "application/json", Authorization: "Bearer " + credential,
      ...(input !== undefined && { "Content-Type": "application/json" }) },
    ...(input !== undefined && { body: JSON.stringify(input) }),
  });
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65_536) throw new Error("Invalid checkout reply");
    chunks.push(chunk);
  }
  return { status: response.status, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

function receiptFiles(input) {
  if (!Array.isArray(input) || input.length > 250 || input.some(item => !item || Object.keys(item).length !== 4 ||
      ![item.key, item.product, item.sku].every(value => typeof value === "string" && productKey.test(value)) ||
      typeof item.label !== "string" || !item.label.trim() || item.label.length > 120)) {
    throw new Error("Configure a bounded download link map for buyer receipts");
  }
  if (new Set(input.map(item => item.key)).size !== input.length) throw new Error("Duplicate receipt file key");
  return input.map(item => ({ ...item }));
}

function receiptPage(title, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    "<title>" + escape(title) + '</title></head><body><main><h1>' + escape(title) + "</h1>" + body + "</main></body></html>";
}

function money(value, currency) {
  if (!Number.isSafeInteger(value) || value < 0 || typeof currency !== "string" || !/^[A-Z]{3}$/u.test(currency)) {
    throw new Error("Invalid order amount");
  }
  const formatter = new Intl.NumberFormat("en", { style: "currency", currency });
  return formatter.format(value / 10 ** formatter.resolvedOptions().maximumFractionDigits);
}

function orderHistory(items, offset) {
  if (!Array.isArray(items) || items.length > 50) throw new Error("Invalid order history");
  if (!items.length) return "<p>No orders found for this account.</p>";
  const links = items.map(order => {
    if (!orderId.test(order?.id) || !Number.isSafeInteger(order.placed)) throw new Error("Invalid order reference");
    const timestamp = new Date(order.placed).toISOString().slice(0, 16).replace("T", " ") + " UTC";
    const contents = timestamp + " · " + money(order.total_minor, order.currency) + " · " +
      (states.get(order.state) ?? "Status unavailable") + " · " + order.id.slice(0, 8);
    return '<li><a href="' + orderRoot + "/" + order.id + '">' + escape(contents) + "</a></li>";
  }).join("");
  const previous = offset > 0 ? '<a href="' + orderRoot + "?offset=" + Math.max(0, offset - 50) + '">Newer orders</a>' : "";
  const next = items.length === 50 && offset < 9950
    ? '<a href="' + orderRoot + "?offset=" + (offset + 50) + '">Older orders</a>' : "";
  return "<ul>" + links + "</ul>" + (previous || next ? "<p>" + [previous, next].filter(Boolean).join(" · ") + "</p>" : "");
}

function receipt(order, id, files) {
  if (order?.id !== id || !Array.isArray(order.lines) || order.lines.length > 25 ||
      !Number.isSafeInteger(order.refunded_minor) || order.refunded_minor < 0 || order.refunded_minor > order.total_minor) {
    throw new Error("Invalid purchase receipt");
  }
  const paid = order.state === "paid";
  const fullyRefunded = order.refunded_minor > 0 && order.refunded_minor === order.total_minor;
  const label = fullyRefunded ? "Fully refunded" : states.get(order.state) ?? "Status unavailable";
  const lines = order.lines.map(item => "<li>" + escape(item.label) + " × " + escape(item.quantity) + "</li>").join("");
  const refunded = order.refunded_minor > 0 ? "<p>Refunded: " + escape(money(order.refunded_minor, order.currency)) + ".</p>" : "";
  const links = paid && !fullyRefunded ? files.filter(file => order.lines.some(item =>
    item.product === file.product && item.sku === file.sku && item.quantity > 0)).map(file =>
    '<li><a href="/downloads/' + id + "/" + file.key + '">' + escape(file.label) + "</a></li>").join("") : "";
  return "<p>Order " + id + "</p><p>" + escape(label) + "</p><p>Total: " + escape(money(order.total_minor, order.currency)) +
    "</p>" + refunded + "<ul>" + lines + "</ul>" + (links ? "<h2>Downloads</h2><ul>" + links + "</ul>" : "") +
    '<p><a href="' + orderRoot + '">Order history</a></p>';
}

export function createCheckoutGateway({
  siteOrigin, theme, commerce, payments, paymentsBearer, authenticate, routes = [], pricingMode = "advanced", downloads, downloadLinks,
}) {
  const site = origin(siteOrigin);
  const shop = origin(commerce);
  const processor = origin(payments);
  const fileService = downloads && origin(downloads);
  if (downloadLinks !== undefined && !fileService) throw new Error("Buyer download receipts require a private Digital Downloads service");
  const receipts = downloadLinks === undefined ? null : receiptFiles(downloadLinks);
  if (!["advanced", "simple"].includes(pricingMode)) throw new Error("Invalid checkout mode");
  const modePage = pricingMode === "simple" ? page.replace('data-checkout-mode="advanced"', 'data-checkout-mode="simple"') : page;
  const checkoutPage = receipts ? modePage.replace('<form id="checkout">', '<p><a href="' + orderRoot + '">Order history</a></p><form id="checkout">') : modePage;
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(paymentsBearer ?? "") || typeof authenticate !== "function") {
    throw new Error("Checkout requires a trusted identity adapter and a private Payments bearer");
  }
  const fallback = createSiteGateway({ siteOrigin: site, theme, routes }).listeners("request")[0];
  function send(response, status, value, mime = "application/json; charset=utf-8") {
    return response.writeHead(status, { "Content-Type": mime, "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    }).end(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }

  return createServer({ requestTimeout: 20_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    const { method, url, headers } = request;
    if (method === "GET" && (url === "/checkout" || (pricingMode === "simple" && url?.startsWith("/checkout?") && url.length < 400))) {
      return send(response, 200, checkoutPage, html);
    }
    if (method === "GET" && url === "/assets/checkout-browser.mjs") return send(response, 200, script, "text/javascript; charset=utf-8");
    const buyerPage = receipts && method === "GET" && url?.length <= 512 &&
      /^\/checkout\/(return|orders)(?:\/([a-f0-9-]{36}))?(?:\?[^\r\n]*)?$/u.exec(url ?? "");
    if (buyerPage) {
      const [, kind, id] = buyerPage;
      const returned = kind === "return";
      const title = returned ? "Checkout returned" : id ? "Order status" : "Order history";
      const signIn = '<p>Sign in through your site account, then open <a href="' + orderRoot + '">order history</a>.</p>';
      const explanation = returned ? "<p>Open an order to see the payment and refund status verified by this shop.</p>" : "";
      try {
        if (id && (returned || !orderId.test(id))) return send(response, 404, receiptPage(title, "<p>Order unavailable.</p>"), html);
        const session = await authenticate(request);
        if (typeof session !== "string" || !sessionToken.test(session)) {
          return send(response, returned ? 200 : 401, receiptPage(title, explanation + signIn), html);
        }
        const offsetValue = returned ? "0" : new URL(url, site).searchParams.get("offset") ?? "0";
        if (!id && !/^\d{1,4}$/u.test(offsetValue)) return send(response, 400, receiptPage(title, "<p>Invalid order history page.</p>"), html);
        const result = await call(shop, id ? "/v1/orders/" + id : "/v1/orders?offset=" + Number(offsetValue), undefined, session);
        if (result.status === 401) return send(response, returned ? 200 : 401, receiptPage(title, explanation + signIn), html);
        if ([403, 404].includes(result.status)) return send(response, 404, receiptPage(title, "<p>Order unavailable.</p>"), html);
        if (result.status !== 200) throw new Error("Commerce order lookup is unavailable");
        return send(response, 200, receiptPage(title, explanation + (id ? receipt(result.value, id, receipts) :
          orderHistory(result.value.orders, Number(offsetValue)))), html);
      } catch {
        if (!response.destroyed) return send(response, 503, receiptPage(title, "<p>Order information is temporarily unavailable.</p>"), html);
      }
    }
    if (method === "GET" && fileService && /^\/downloads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-z0-9_-]{2,64}$/u.test(url ?? "")) {
      try {
        const session = await authenticate(request);
        if (typeof session !== "string" || !sessionToken.test(session)) {
          return send(response, 401, { error: "Sign in to view purchased files" });
        }
        const result = await fetch(fileService + url, { redirect: "error", credentials: "omit",
          headers: { Authorization: "Bearer " + session }, signal: AbortSignal.timeout(10000),
        });
        const disposition = result.headers.get("content-disposition") ?? "";
        const length = Number(result.headers.get("content-length"));
        if (!result.ok || !/^attachment; filename="[A-Za-z0-9][A-Za-z0-9_-]{0,89}\.[a-z0-9]{1,10}"$/u.test(disposition) ||
            !Number.isSafeInteger(length) || length <= 0 || length > 8 * 1024 * 1024) {
          await result.body?.cancel();
          return send(response, result.status === 404 ? 404 : 503, { error: "Download unavailable" });
        }
        const bytes = Buffer.from(await result.arrayBuffer());
        if (bytes.length !== length) return send(response, 503, { error: "Download unavailable" });
        return response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": disposition,
          "Content-Length": bytes.length, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        }).end(bytes);
      } catch { return send(response, 503, { error: "Download unavailable" }); }
    }
    if (!stages.has(url)) return fallback(request, response);
    if (method !== "POST" || headers.origin !== site) return send(response, 403, { error: "Submit checkout from this site" });
    try {
      const session = await authenticate(request);
      if (typeof session !== "string" || !sessionToken.test(session)) {
        return send(response, 401, { error: "Sign in before continuing to checkout" });
      }
      const cart = await body(request);
      if (!cart || Array.isArray(cart) || typeof cart !== "object") return send(response, 400, { error: "Invalid checkout payload" });
      if (pricingMode === "simple" && (Object.hasOwn(cart, "checkout") ||
          (url === "/checkout/order" && (typeof cart.quote !== "string" || !/^[a-f0-9]{64}$/u.test(cart.quote))))) {
        return send(response, 400, { error: "Review a simple checkout total before continuing" });
      }
      const priced = await call(shop, url === "/checkout/order" ? "/v1/orders" : "/v1/orders/quote", cart, session);
      if (priced.status >= 400 || url === "/checkout/quote") return send(response, priced.status, priced.value);
      const order = priced.value;
      if (order.state !== "held" || order.id !== cart.request_id) return send(response, 409, { error: "This order cannot open a payment" });
      const checkout = await call(processor, "/v1/integrations/checkout", { order_id: order.id }, paymentsBearer);
      if (checkout.status >= 400) return send(response, checkout.status, { error: "Test checkout is unavailable" });
      const target = new URL(checkout.value.checkout_url);
      if (target.origin !== "https://checkout.stripe.com" || target.username || target.password || !target.pathname.startsWith("/c/pay/")) {
        return send(response, 503, { error: "Unrecognized test checkout destination" });
      }
      return send(response, 200, { order_id: order.id, checkout_url: target.href });
    } catch {
      if (!response.destroyed) return send(response, 503, { error: "Checkout is temporarily unavailable; retry the same order" });
    }
  });
}
