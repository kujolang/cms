import { createHash } from "node:crypto";

export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const safeBearer = /^[A-Za-z0-9._~-]{32,250}$/;
export const providerId = /^[0-9]{1,30}$/;
export const hash = (value) => createHash("sha256").update(value).digest();

export class SocialError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export function shape(value, keys) {
  if (!object(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new SocialError(400, "Unexpected request fields.");
}
export function origin(value, policy = "cms") {
  const url = new URL(value);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const safe = policy === "fixture" ? local && url.protocol === "http:" :
    url.protocol === "https:" || policy === "cms" && local && url.protocol === "http:";
  if (!safe || policy === "provider" && local || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Configure a fixed credential-free origin with the required transport.");
  }
  return url.origin;
}
export function revision(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new SocialError(400, "Use the reviewed positive revision.");
  return value;
}
export function draft(value, maxText = 500) {
  const { text, warning, visibility, deliver_at } = value;
  const clean = (body, max) => typeof body === "string" && body.isWellFormed() && !/[\x00-\x08\x0b-\x1f]/.test(body) && [...body].length <= max;
  const datetime = typeof deliver_at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(deliver_at) ?
    Date.parse(deliver_at) : NaN;
  if (!clean(text, maxText) || !text.trim() || !clean(warning, 100) ||
      !["public", "unlisted", "private"].includes(visibility) ||
      !Number.isFinite(datetime) || new Date(datetime).toISOString() !== deliver_at) {
    throw new SocialError(400, "Use bounded text, an allowed visibility and an ISO UTC delivery time within 90 days.");
  }
  return { text: text.trim(), warning: warning.trim(), visibility, deliver_at: datetime };
}
export function validateSchedule(delivery, now) {
  if (delivery < now - 60_000 || delivery > now + 90 * 86_400_000) {
    throw new SocialError(400, "Use an ISO UTC delivery time within 90 days.");
  }
}
export async function readBytes(stream, limit) {
  if (!stream) throw new SocialError(400, "Missing request body.");
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.byteLength;
    if (length > limit) throw new SocialError(413, "Body exceeds its byte limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function json(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new SocialError(400, "Invalid UTF-8 JSON."); }
}
