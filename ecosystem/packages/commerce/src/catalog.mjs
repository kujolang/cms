export const key = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export class CheckoutError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function fields(input, allowed) {
  if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).some(name => !allowed.includes(name))) {
    throw new CheckoutError(400, "Invalid commerce payload");
  }
}
export function parseProduct(row) {
  if (row?.status !== "published" || row.content_type_key !== "product" || typeof row.slug !== "string" ||
      !key.test(row.slug) || typeof row.title !== "string") return null;
  let meta;
  try { meta = JSON.parse(row.meta_json)?.commerce; }
  catch { return null; }
  if (meta?.schema !== "kujo.cms.commerce.product/v1" ||
      typeof meta.currency !== "string" || !/^[A-Z]{3}$/u.test(meta.currency) ||
      !["physical","digital"].includes(meta.kind) || !Array.isArray(meta.variants) ||
      meta.variants.length < 1 || meta.variants.length > 25) return null;
  const variants = [];
  for (const value of meta.variants) {
    if (typeof value?.sku !== "string" || !key.test(value.sku) || typeof value.label !== "string" ||
        !value.label.trim() || value.label.length > 120 || !Number.isSafeInteger(value.price_minor) ||
        value.price_minor < 1 || value.price_minor > 100_000_000 || variants.some(item => item.sku === value.sku)) return null;
    if (value.tax_code !== undefined && (typeof value.tax_code !== "string" || !key.test(value.tax_code))) return null;
    if (value.weight_grams !== undefined && (!Number.isSafeInteger(value.weight_grams) || value.weight_grams < 1 || value.weight_grams > 100_000)) return null;
    variants.push({
      sku: value.sku, label: value.label, price_minor: value.price_minor,
      ...(value.tax_code && { tax_code: value.tax_code }), ...(value.weight_grams && { weight_grams: value.weight_grams }),
    });
  }
  return { slug: row.slug, title: row.title.slice(0, 200), kind: meta.kind, currency: meta.currency, variants };
}
export function orderRequest(body) {
  fields(body, ["request_id", "items", "checkout", "quote"]);
  if (typeof body.request_id !== "string" || !uuid.test(body.request_id) ||
      !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 25) {
    throw new CheckoutError(400, "Invalid cart or request ID");
  }
  const items = body.items.map(value => {
    fields(value, ["product", "sku", "quantity"]);
    if (typeof value.product !== "string" || !key.test(value.product) || typeof value.sku !== "string" ||
        !key.test(value.sku) || !Number.isInteger(value.quantity) || value.quantity < 1 || value.quantity > 100) {
      throw new CheckoutError(400, "Invalid item");
    }
    return { product: value.product, sku: value.sku, quantity: value.quantity };
  }).sort((a,b) => a.sku.localeCompare(b.sku));
  if (new Set(items.map(item => item.sku)).size !== items.length) throw new CheckoutError(400, "Duplicate SKU");
  if (body.quote !== undefined && (typeof body.quote !== "string" || !/^[a-f0-9]{64}$/u.test(body.quote))) {
    throw new CheckoutError(400, "Invalid simple quote fingerprint");
  }
  if (body.checkout === undefined) return { request_id: body.request_id, items, ...(body.quote && { quote: body.quote }) };
  if (body.quote !== undefined) throw new CheckoutError(400, "Bind the fingerprint to the matching checkout configuration");
  const checkout = body.checkout;
  fields(checkout, ["country", "region", "method", "coupon", "quote"]);
  if (typeof checkout.country !== "string" || !/^[A-Z]{2}$/u.test(checkout.country) ||
      (checkout.region !== undefined && (typeof checkout.region !== "string" || !/^[A-Z0-9]{1,6}$/u.test(checkout.region))) ||
      typeof checkout.method !== "string" || !key.test(checkout.method) ||
      (checkout.coupon !== undefined && (typeof checkout.coupon !== "string" || !/^[A-Z0-9_-]{2,40}$/u.test(checkout.coupon))) ||
      (checkout.quote !== undefined && (typeof checkout.quote !== "string" || !/^[a-f0-9]{64}$/u.test(checkout.quote)))) {
    throw new CheckoutError(400, "Invalid checkout destination, delivery method or coupon");
  }
  return { request_id: body.request_id, items, checkout: {
    country: checkout.country, ...(checkout.region && { region: checkout.region }), method: checkout.method,
    ...(checkout.coupon && { coupon: checkout.coupon }), ...(checkout.quote && { quote: checkout.quote }),
  } };
}
