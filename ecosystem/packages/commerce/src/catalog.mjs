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
    variants.push({ sku: value.sku, label: value.label, price_minor: value.price_minor });
  }
  return { slug: row.slug, title: row.title.slice(0, 200), kind: meta.kind, currency: meta.currency, variants };
}
export function orderRequest(body) {
  fields(body, ["request_id", "items"]);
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
  return { request_id: body.request_id, items };
}
