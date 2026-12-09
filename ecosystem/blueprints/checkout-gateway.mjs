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
  const response = await fetch(base + path, { method: "POST", signal: AbortSignal.timeout(15000), redirect: "error", credentials: "omit",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + credential },
    body: JSON.stringify(input),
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

export function createCheckoutGateway({
  siteOrigin, theme, commerce, payments, paymentsBearer, authenticate, routes = [], pricingMode = "advanced", downloads,
}) {
  const site = origin(siteOrigin);
  const shop = origin(commerce);
  const processor = origin(payments);
  const fileService = downloads && origin(downloads);
  if (!["advanced", "simple"].includes(pricingMode)) throw new Error("Invalid checkout mode");
  const checkoutPage = pricingMode === "simple" ? page.replace('data-checkout-mode="advanced"', 'data-checkout-mode="simple"') : page;
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(paymentsBearer ?? "") || typeof authenticate !== "function") {
    throw new Error("Checkout requires a trusted identity adapter and a private Payments bearer");
  }
  const fallback = createSiteGateway({ siteOrigin: site, theme, routes }).listeners("request")[0];
  function send(response, status, value, mime = "application/json; charset=utf-8") {
    return response.writeHead(status, { "Content-Type": mime, "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    }).end(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }

  return createServer({ requestTimeout: 20_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    const { method, url, headers } = request;
    if (method === "GET" && (url === "/checkout" || (pricingMode === "simple" && url?.startsWith("/checkout?") && url.length < 400))) {
      return send(response, 200, checkoutPage, "text/html; charset=utf-8");
    }
    if (method === "GET" && url === "/assets/checkout-browser.mjs") return send(response, 200, script, "text/javascript; charset=utf-8");
    if (method === "GET" && fileService && /^\/downloads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-z0-9_-]{2,64}$/u.test(url ?? "")) {
      try {
        const session = await authenticate(request);
        if (typeof session !== "string" || !/^cms_session_[a-f0-9]{64}$/u.test(session)) {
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
      if (typeof session !== "string" || !/^cms_session_[a-f0-9]{64}$/u.test(session)) {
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
