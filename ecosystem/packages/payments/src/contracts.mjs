import { validateMoney } from "@kujolang/commerce";

export const localId = /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
export const secret = /^[A-Za-z0-9._~-]{32,200}$/;

export class PaymentError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function shape(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new PaymentError("The request contains unsupported fields.");
  }
}

export function money(amount, currency) {
  if (validateMoney({ amount, currency }).length || amount < 1 || amount > 99_999_999) {
    throw new PaymentError("Use a positive exact integer amount and an uppercase currency.");
  }
  return { amount, currency };
}

export function origin(value, { loopback = false } = {}) {
  const url = new URL(value);
  const local = loopback && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" || url.hash || url.search) {
    throw new Error("Use a credential-free HTTPS origin or an authorized loopback fixture.");
  }
  return url.origin;
}

export async function readJson(response, maximum = 128 * 1024) {
  if (!response.body) throw new PaymentError("The upstream response was empty.", 502);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > maximum) throw new PaymentError("The upstream response exceeded its byte limit.", 502);
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new PaymentError("The upstream response was not valid JSON.", 502); }
}
