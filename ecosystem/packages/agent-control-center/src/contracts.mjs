import { createHash } from "node:crypto";
export const secret = /^[A-Za-z0-9._~-]{32,200}$/;
export const hash = (text) => createHash("sha256").update(text).digest();

export class ControlError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function shape(value, keys) {
  if (!object(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new ControlError(400, "Unexpected request fields.");
}
export function baseOrigin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!loopback && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use a credential-free HTTPS or loopback CMS origin.");
  }
  return url.origin;
}

export const scopeKey = /^[a-z][a-z0-9_-]{0,63}$/;
export const capabilityName = /^[a-z][a-z0-9_-]{0,79}\/[a-z][a-z0-9_-]{0,79}$/;
export const dispatchId = /^run-[0-9]{4,20}-[0-9]{1,14}$/;
export const ledgerId = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,159}$/;
export const invocationId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,159}$/;
export const approvalCapability = "seo/update-entry";
export const automationSummary = "plugin-automation/automation-summary";
const runtimes = new Set(["agents-sdk", "dispatch", "mcp"]);
const safeNumber = (value) => Number.isSafeInteger(value) && value > 0;
const nonempty = (text) => typeof text === "string" && text.trim().length > 0 && text.length <= 100 && !/[\x00-\x1f]/.test(text);
const matches = (pattern) => (value) => typeof value === "string" && pattern.test(value);

function uniqueList(value, bound, validate) {
  return Array.isArray(value) && value.length <= bound && value.every(validate) && new Set(value).size === value.length;
}

export function registry(source) {
  shape(source, ["agents", "assignments"]);
  if (!Array.isArray(source.agents) || source.agents.length > 100 || !Array.isArray(source.assignments) || source.assignments.length > 200) {
    throw new Error("Registry limits are 100 agents and 200 assignments.");
  }
  const agents = new Map();
  for (const agent of source.agents) {
    shape(agent, ["key", "name", "runtime", "capabilities"]);
    if (!matches(scopeKey)(agent.key) || agents.has(agent.key) || !nonempty(agent.name) || !runtimes.has(agent.runtime) ||
        !uniqueList(agent.capabilities, 10, matches(capabilityName))) throw new Error("Invalid agent registration.");
    agents.set(agent.key, { ...agent, capabilities: [...agent.capabilities] });
  }
  const assignments = new Map();
  for (const assignment of source.assignments) {
    shape(assignment, ["key", "agent", "label", "entry_id", "operators", "capabilities", "approvals", "dispatch", "runledger"]);
    const granted = agents.get(assignment.agent);
    if (!matches(scopeKey)(assignment.key) || assignments.has(assignment.key) || !granted || !nonempty(assignment.label) ||
        !safeNumber(assignment.entry_id) || !uniqueList(assignment.operators, 20, safeNumber) || !assignment.operators.length ||
        !uniqueList(assignment.capabilities, 10, (item) => granted.capabilities.includes(item)) ||
        !uniqueList(assignment.dispatch, 10, matches(dispatchId)) || !uniqueList(assignment.runledger, 10, matches(ledgerId)) ||
        !Array.isArray(assignment.approvals) || assignment.approvals.length > 10) throw new Error("Invalid scoped assignment.");
    const approvals = new Map();
    for (const link of assignment.approvals) {
      shape(link, ["ability", "invocation_id", "review"]);
      if (link.ability !== approvalCapability || !assignment.capabilities.includes(link.ability) ||
          !matches(invocationId)(link.invocation_id) || !nonempty(link.review) || approvals.has(link.invocation_id)) {
        throw new Error("Invalid approval reference. Only explicitly reviewed native SEO metadata invocations may be linked.");
      }
      approvals.set(link.invocation_id, { ...link });
    }
    assignments.set(assignment.key, { ...assignment, approvals });
  }
  return { agents, assignments };
}

export async function readBytes(stream, limit) {
  if (!stream) throw new ControlError(400, "Missing response body.");
  let count = 0;
  const chunks = [];
  for await (const chunk of stream) {
    if ((count += chunk.byteLength) > limit) throw new ControlError(413, "Body exceeds its byte limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function json(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new ControlError(400, "Invalid UTF-8 JSON."); }
}
