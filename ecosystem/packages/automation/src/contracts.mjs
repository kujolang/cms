import { createHash, timingSafeEqual } from "node:crypto";

const slug = /^[a-z][a-z0-9_-]{0,63}$/;
const entrySlug = /^[a-z0-9][a-z0-9_-]{0,239}$/;
const envelopeId = /^[a-zA-Z0-9_-]{12,80}$/;
export const secret = /^[A-Za-z0-9._~-]{32,200}$/;
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hookTypes = new Map([["entry.created", "created"], ["entry.updated", "updated"], ["entry.published", "published"]]);
const states = new Set(["draft", "published", "scheduled", "archived"]);
const actions = new Set(["review_metadata", "dispatch_review", "propose_review_marker"]);
export const hash = (text) => createHash("sha256").update(text).digest();

export class AutomationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function shape(value, keys) {
  if (!object(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new AutomationError(400, "Unexpected request fields.");
}
export function baseOrigin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!loopback && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use a credential-free HTTPS or loopback CMS origin.");
  }
  return url.origin;
}
export function rules(source, dispatchConfigured) {
  if (!Array.isArray(source) || !source.length || source.length > 40) throw new Error("Configure between 1 and 40 automation rules.");
  const keys = new Set();
  return source.map((item) => {
    shape(item, ["key", "trigger", "conditions", "action"]);
    shape(item.conditions, ["content_type", "status"]);
    const { content_type, status } = item.conditions;
    if (!slug.test(item.key ?? "") || keys.has(item.key) || !hookTypes.has(item.trigger) ||
        !actions.has(item.action) || content_type !== undefined && !slug.test(content_type) ||
        status !== undefined && !states.has(status) || item.action === "dispatch_review" && !dispatchConfigured ||
        item.action === "propose_review_marker" && (item.trigger !== "entry.created" || status !== "draft")) {
      throw new Error("Invalid rule. Metadata changes require a draft creation trigger, and Dispatch requires a reviewed local runner.");
    }
    keys.add(item.key);
    return { key: item.key, trigger: item.trigger, conditions: { ...item.conditions }, action: item.action };
  });
}
export const runStates = ["queued","running","approved","applying","awaiting_approval","completed","failed","rejected","skipped"];
export function previewEvent(input) {
  shape(input, ["type", "content_type", "status", "explain"]);
  if (!hookTypes.has(input.type) || typeof input.content_type !== "string" || !slug.test(input.content_type) ||
      !states.has(input.status) || (input.type === "entry.published" && input.status !== "published") ||
      (input.explain !== undefined && typeof input.explain !== "boolean")) {
    throw new AutomationError(400, "Supply a supported event type, content type, and state.");
  }
  return input;
}
export async function readBytes(stream, limit) {
  if (!stream) throw new AutomationError(400, "Missing response body.");
  let count = 0;
  const chunks = [];
  for await (const chunk of stream) {
    if ((count += chunk.byteLength) > limit) throw new AutomationError(413, "Body exceeds its byte limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function json(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new AutomationError(400, "Invalid UTF-8 JSON."); }
}
export function verifiedEvent(bytes, headers, key, now) {
  const candidate = /^sha256=([0-9a-f]{64})$/.exec(headers["x-cms-webhook-signature"] ?? "");
  const signature = createHash("sha256").update(bytes).update(".").update(key).digest();
  if (!candidate || !timingSafeEqual(signature, Buffer.from(candidate[1], "hex"))) throw new AutomationError(401, "Invalid CMS webhook signature.");
  const event = json(bytes);
  const data = event?.data;
  const seconds = typeof event?.occurred_at === "string" && /^[0-9]{9,12}$/.test(event.occurred_at) ? Number(event.occurred_at) : NaN;
  if (!event || !object(data) || !hookTypes.has(event.event_type) || !envelopeId.test(event.event_id ?? "") ||
      event.event_id !== headers["x-cms-webhook-id"] || event.event_type !== headers["x-cms-webhook-event"] ||
      event.action !== hookTypes.get(event.event_type) || event.resource !== "entry" ||
      !Number.isSafeInteger(seconds) || seconds * 1000 > now + 300_000 || seconds * 1000 < now - 7 * 86400_000 ||
      !Number.isSafeInteger(data.entry_id) || data.entry_id <= 0 || !slug.test(data.content_type_key ?? "") ||
      !entrySlug.test(data.slug ?? "") || !states.has(data.status) || event.event_type === "entry.published" && data.status !== "published") {
    throw new AutomationError(422, "Unsupported or mismatched CMS entry event.");
  }
  return { id: event.event_id, type: event.event_type, occurred_at: seconds * 1000, entry_id: data.entry_id,
    content_type: data.content_type_key, slug: data.slug, status: data.status, digest: hash(bytes).toString("hex") };
}
