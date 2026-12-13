import { createHash } from "node:crypto";
import { AutomationError, baseOrigin, json, object, readBytes } from "./contracts.mjs";

const composeFields = ["id", "content_type_key", "slug", "title", "excerpt", "body", "status", "meta_json", "author_id",
  "published_at", "unpublish_at"];
const sha256 = text => createHash("sha256").update(text).digest("hex");

function version(entry, terms) {
  if (!["string", "number"].includes(typeof entry?.updated_at) || !Array.isArray(terms) ||
      terms.some(term => !Number.isSafeInteger(term?.id) || term.id <= 0)) {
    throw new AutomationError(503, "CMS did not return the requested entry version.");
  }
  const termIds = terms.map(term => term.id).sort((a, b) => a - b);
  const fields = composeFields.map(field => sha256(entry[field] == null ? "n" : "v" + String(entry[field])));
  const fingerprint = sha256(fields.join("") + ":" + termIds.join(","));
  const timestamp = String(entry.updated_at);
  return { fingerprint, timestamp, version: timestamp + ":" + fingerprint };
}

export function cmsClient({ origin, token, fetchImpl = fetch }) {
  const base = baseOrigin(origin);
  async function call(path, { session, body } = {}) {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method: body ? "PATCH" : "GET", redirect: "error", signal: AbortSignal.timeout(4500),
        headers: session ? { "x-cms-session": session } : {
          authorization: "Bearer " + token, ...(body && { "content-type": "application/json" }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new AutomationError(503, "CMS connection unavailable."); }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 409 && body) throw new AutomationError(409, "The approved CMS draft changed or was locked.");
      if (response.status === 404 || response.status === 401 || response.status === 403) {
        throw new AutomationError(response.status, "CMS did not allow the operation.");
      }
      throw new AutomationError(503, "CMS operation needs retry.");
    }
    let envelope;
    try { envelope = json(await readBytes(response.body, 2 * 1024 * 1024)); }
    catch { throw new AutomationError(503, "CMS returned an invalid response."); }
    if (envelope?.ok !== true || !object(envelope.data)) throw new AutomationError(503, "CMS returned an invalid response envelope.");
    return envelope.data;
  }
  async function active() {
    const { plugins } = await call("/v1/extensions/catalog");
    if (!Array.isArray(plugins)) throw new AutomationError(503, "CMS did not return its extension catalog.");
    return plugins.some(item => item.status === "active" && item.manifest?.key === "automation");
  }
  return {
    active,
    async operator(session) {
      const response = await call("/v1/auth/me", { session });
      const actor = response.user;
      if (response.authenticated !== true || actor?.status !== "active" || !Number.isSafeInteger(actor.id) || actor.id < 1 ||
          !Array.isArray(actor.permissions) || !actor.permissions.some((permission) => ["*", "admin.plugins"].includes(permission))) {
        throw new AutomationError(403, "An active CMS operator with admin.plugins is required.");
      }
      return actor.id;
    },
    async entry(id) {
      const result = await call("/v1/entries/" + id);
      if (result.id !== id || typeof result.content_type_key !== "string" || typeof result.slug !== "string") {
        throw new AutomationError(503, "CMS did not return the requested entry.");
      }
      const metadataText = (result.meta_json ?? "{}").trim();
      let metadata;
      try { metadata = JSON.parse(metadataText); }
      catch { throw new AutomationError(422, "Entry metadata is not a supported JSON object."); }
      if (!object(metadata)) throw new AutomationError(422, "Entry metadata is not a supported JSON object.");
      return { id, metadata, metadataText, slug: result.slug, type: result.content_type_key, status: result.status,
        ...version(result, result.terms), title: String(result.title ?? ""), excerpt: String(result.excerpt ?? "") };
    },
    async markReview(entry, runId) {
      const contracts = await call("/v1/extensions/contracts");
      if (contracts.content_workflow?.compose_entry_guard !== "sha256/v1") {
        throw new AutomationError(503, "The CMS guarded compose contract is required for approved writes.");
      }
      if (!(await active())) throw new AutomationError(503, "Automation is paused.");
      // Append the one reserved member without decoding and re-encoding unrelated JSON numbers.
      const separator = Object.keys(entry.metadata).length ? "," : "";
      const marker = JSON.stringify({ state: "needs_review", run_id: runId });
      const meta = entry.metadataText.slice(0, -1) + separator + '"kujo_automation_review":' + marker + "}";
      const updated = await call("/v1/entries/" + entry.id + "/compose", {
        body: { expected_updated_at: entry.timestamp, expected_entry_sha256: entry.fingerprint,
          revision_note: "automation.review-marker " + runId,
          entry: { meta },
        },
      });
      if (updated.entry?.id !== entry.id) {
        throw new AutomationError(503, "CMS did not confirm the updated draft version.");
      }
      return version(updated.entry, updated.terms);
    },
  };
}
