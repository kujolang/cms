import { CheckoutError, key } from "./catalog.mjs";

function origin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (value !== url.origin || (url.protocol !== "https:" && !loopback)) throw new Error("Expected a trusted checkout service origin");
  return url.origin;
}

async function service(base, path, payload, bearer) {
  const response = await fetch(base + path, {
    method: "POST", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4500),
    headers: { "Content-Type": "application/json", ...(bearer && { Authorization: "Bearer " + bearer }) },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if ([400,404,409,422].includes(response.status)) throw new CheckoutError(409, "A checkout quote changed or is unavailable");
    throw new CheckoutError(503, "A checkout service is temporarily unavailable");
  }
  let size = 0;
  const chunks = [];
  for await (const item of response.body) {
    size += item.length;
    if (size > 65_536) throw new CheckoutError(503, "Invalid checkout service response");
    chunks.push(item);
  }
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new CheckoutError(503, "Invalid checkout service response"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CheckoutError(503, "Invalid checkout service response");
  return value;
}

export function createPricing({ shippingOrigin, taxesOrigin, discountsOrigin, taxesBearer, discountsBearer, shippingTaxCode }) {
  const shipping = origin(shippingOrigin);
  const taxes = origin(taxesOrigin);
  const discounts = origin(discountsOrigin);
  const secret = /^[A-Za-z0-9_-]{32,128}$/u;
  if (!secret.test(taxesBearer ?? "") || !secret.test(discountsBearer ?? "") || taxesBearer === discountsBearer ||
      typeof shippingTaxCode !== "string" || !key.test(shippingTaxCode)) throw new Error("Configure separate checkout service credentials and shipping tax class");
  return {
    async plan(cart, lines) {
      const { checkout } = cart;
      const currency = lines[0].currency;
      if (lines.some(item => item.currency !== currency || typeof item.tax_code !== "string")) {
        throw new CheckoutError(409, "Every checkout line needs a trusted tax class and matching currency");
      }
      const physical = lines.filter(item => item.kind === "physical");
      const subtotal = lines.reduce((sum, item) => sum + item.price_minor * item.quantity, 0);
      const destination = { country: checkout.country, ...(checkout.region && { region: checkout.region }), currency };
      let shipment = null;
      if (physical.length) {
        if (physical.some(item => !Number.isSafeInteger(item.weight_grams))) throw new CheckoutError(409, "A physical variant has no shipping weight");
        const grams = physical.reduce((sum, item) => sum + item.weight_grams * item.quantity, 0);
        const quoted = await service(shipping, "/v1/quote", { ...destination, grams, subtotal_minor: subtotal });
        if (!Number.isSafeInteger(quoted.revision) || quoted.revision < 1 || quoted.revision > 1_000_000 || !Array.isArray(quoted.methods)) {
          throw new CheckoutError(503, "Invalid shipping quote response");
        }
        const selected = quoted.methods.find(method => method?.method === checkout.method && method.currency === currency);
        if (!selected || !Number.isSafeInteger(selected.amount_minor) || selected.amount_minor < 0) {
          throw new CheckoutError(409, "Shipping method is unavailable");
        }
        shipment = { method: selected.method, amount_minor: selected.amount_minor, rate_revision: quoted.revision, grams };
      } else if (checkout.method !== "digital") {
        throw new CheckoutError(400, "Use digital delivery for a digital-only order");
      }
      let coupon = null;
      if (checkout.coupon) {
        const request = { code: checkout.coupon, currency, order_id: cart.request_id,
          lines: lines.map(item => ({ sku: item.sku, quantity: item.quantity, unit_minor: item.price_minor })),
        };
        const discount = await service(discounts, "/v1/preview", request, discountsBearer);
        if (discount.currency !== currency || discount.subtotal_minor !== subtotal || discount.eligible_minor !== subtotal ||
            !Number.isSafeInteger(discount.discount_minor) || discount.discount_minor < 1 || discount.discount_minor > subtotal ||
            !Number.isSafeInteger(discount.coupon_version)) {
          throw new CheckoutError(409, "This checkout requires a coupon eligible for all cart lines");
        }
        coupon = { request: { ...request, expected_coupon_version: discount.coupon_version }, amount_minor: discount.discount_minor };
      }
      const discount = BigInt(coupon?.amount_minor ?? 0);
      let allocated = 0n;
      let amountSeen = 0n;
      const taxLines = lines.map((item, index) => {
        const amount = BigInt(item.price_minor) * BigInt(item.quantity);
        amountSeen += amount;
        const apportioned = discount * amountSeen / BigInt(subtotal);
        const reduction = apportioned - allocated;
        allocated = apportioned;
        return { id: "item-" + (index + 1), tax_code: item.tax_code, amount_minor: Number(amount - reduction) };
      });
      if (shipment?.amount_minor) taxLines.push({ id: "shipping", tax_code: shippingTaxCode, amount_minor: shipment.amount_minor });
      const taxRequest = { ...destination, amounts: "exclusive", items: taxLines };
      const tax = await service(taxes, "/v1/quote", taxRequest, taxesBearer);
      const net = subtotal - Number(discount) + (shipment?.amount_minor ?? 0);
      if (tax.currency !== currency || tax.net_minor !== net || !/^[a-f0-9]{64}$/u.test(tax.fingerprint ?? "") ||
          !Number.isSafeInteger(tax.tax_minor) || tax.tax_minor < 0 ||
          tax.gross_minor !== net + tax.tax_minor || !Number.isSafeInteger(tax.gross_minor) || tax.gross_minor <= 0) {
        throw new CheckoutError(409, "Tax service returned an invalid payable total");
      }
      return { currency, subtotal_minor: subtotal, discount_minor: Number(discount), shipment,
        tax_minor: tax.tax_minor, total_minor: tax.gross_minor, taxRequest, taxFingerprint: tax.fingerprint, coupon };
    },
    async finalize(id, plan) {
      const record = await service(taxes, "/v1/records/" + id, { quote: plan.taxRequest, fingerprint: plan.taxFingerprint }, taxesBearer);
      if (record.transaction_id !== id || record.calculation?.fingerprint !== plan.taxFingerprint) {
        throw new CheckoutError(503, "Tax receipt could not be verified");
      }
      if (!plan.coupon) return { tax_fingerprint: plan.taxFingerprint, redemption_id: null };
      const coupon = await service(discounts, "/v1/redeem", plan.coupon.request, discountsBearer);
      if (coupon.order_id !== id || coupon.discount_minor !== plan.coupon.amount_minor ||
          coupon.coupon_version !== plan.coupon.request.expected_coupon_version || typeof coupon.id !== "string") {
        throw new CheckoutError(503, "Coupon receipt could not be verified");
      }
      return { tax_fingerprint: plan.taxFingerprint, redemption_id: coupon.id };
    },
  };
}
