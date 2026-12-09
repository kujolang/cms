import { AutomationError, baseOrigin, json, object, readBytes } from "./contracts.mjs";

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
      await response.body?.cancel();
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
  return {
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
      if (result.id !== id || typeof result.content_type_key !== "string" || typeof result.slug !== "string" ||
          !["string", "number"].includes(typeof result.updated_at)) throw new AutomationError(503, "CMS did not return the requested entry version.");
      let metadata;
      try { metadata = JSON.parse(result.meta_json ?? "{}"); }
      catch { throw new AutomationError(422, "Entry metadata is not a supported JSON object."); }
      if (!object(metadata)) throw new AutomationError(422, "Entry metadata is not a supported JSON object.");
      return { id, metadata, slug: result.slug, type: result.content_type_key, status: result.status,
        version: String(result.updated_at), title: String(result.title ?? ""), excerpt: String(result.excerpt ?? "") };
    },
    async markReview(entry, runId) {
      const updated = await call("/v1/entries/" + entry.id + "/compose", {
        body: { expected_updated_at: entry.version, revision_note: "automation.review-marker " + runId,
          entry: { meta: { ...entry.metadata, kujo_automation_review: { state: "needs_review", run_id: runId } } },
        },
      });
      if (updated.entry?.id !== entry.id || !["string", "number"].includes(typeof updated.entry.updated_at)) {
        throw new AutomationError(503, "CMS did not confirm the updated draft version.");
      }
      return { version: String(updated.entry.updated_at) };
    },
  };
}
