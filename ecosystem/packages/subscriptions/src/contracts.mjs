import { validateMoney } from "@kujolang/commerce";

export const slug = /^[a-z][a-z0-9_-]{1,63}$/;
export const localId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const bearer = /^[a-zA-Z0-9._~-]{32,200}$/;
export const priceId = /^price_[A-Za-z0-9_]{5,160}$/;

export class SubscriptionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function shape(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new SubscriptionError("Unexpected fields.");
  }
}
export function origin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!loopback && url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use a credential-free HTTPS origin or loopback fixture.");
  }
  return url.origin;
}
export function planBook(source) {
  if (!Array.isArray(source) || source.length < 1 || source.length > 50) throw new Error("Configure 1–50 subscription plans.");
  const plans = new Map();
  const prices = new Map();
  for (const plan of source) {
    shape(plan, ["key", "tier", "stripe_price", "currency", "amount_minor", "interval"]);
    if (!slug.test(plan.key ?? "") || plans.has(plan.key) || !slug.test(plan.tier ?? "") ||
        !priceId.test(plan.stripe_price ?? "") || prices.has(plan.stripe_price) || !["month", "year"].includes(plan.interval) ||
        validateMoney({ amount: plan.amount_minor, currency: plan.currency }).length ||
        plan.amount_minor < 1 || plan.amount_minor > 99_999_999) throw new Error("Invalid or duplicate subscription plan.");
    plans.set(plan.key, { ...plan });
    prices.set(plan.stripe_price, plans.get(plan.key));
  }
  return { plans, prices };
}
export async function readBytes(body, maximum) {
  if (!body) throw new SubscriptionError("Empty request body.");
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > maximum) throw new SubscriptionError("Request exceeds its byte limit.", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function parse(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new SubscriptionError("Invalid UTF-8 JSON."); }
}
