import { DeliveryError } from "./provider.mjs";
import { DeliveryGateError } from "./cms.mjs";
import { draft, revision, shape, SocialError, uuid, validateSchedule } from "./contracts.mjs";

const retryDelays = [60_000, 5 * 60_000, 15 * 60_000];
const fields = ["text", "warning", "visibility", "deliver_at"];

export function socialService({ store, provider, now, enabled, assertActive }) {
  let active;
  function read(id, actor) {
    const row = store.get(id);
    if (!row || !actor.approve && row.author !== actor.id) throw new SocialError(404, "Social post not found.");
    return row;
  }
  function view(row) {
    const destination = row.destination === provider.digest ? provider.destination : null;
    const statusId = destination && row.state === "needs_review" && Number.isSafeInteger(row.last_attempt_at)
      ? provider.reconciliationId?.(row) : null;
    return {
      id: row.id, state: row.state, revision: row.revision, author: row.author, approver: row.approver,
      preview: { text: row.text, warning: row.warning, visibility: row.visibility, deliver_at: new Date(row.deliver_at).toISOString(),
        destination },
      attempts: row.attempts,
      receipt: row.provider_id ? { id: row.provider_id, url: row.provider_url, created_at: new Date(row.provider_at).toISOString() } : null,
      ...(statusId && { reconciliation_status_id: statusId }),
    };
  }
  function assertApprover(actor) {
    if (!actor.approve) throw new SocialError(403, "CMS social.approve permission is required.");
  }
  function assertEditor(actor) {
    if (!actor.edit) throw new SocialError(403, "CMS social.edit permission is required.");
  }
  function approvedFields(value) {
    const fields = draft(value, provider.maxText);
    provider.validateDraft?.(fields);
    return fields;
  }
  async function next() {
    const row = store.claim();
    if (!row) return null;
    if (row.destination !== provider.digest) return view(store.finish(row, "failed", { reason: "destination_changed" }));
    let receipt;
    try {
      receipt = await provider.deliver(row, assertActive);
    } catch (error) {
      if (error instanceof DeliveryGateError) {
        store.defer(row);
        throw error;
      }
      const disposition = error instanceof DeliveryError ? error.disposition : "needs_review";
      const reason = error instanceof DeliveryError ? error.reason : "provider_outcome_unknown";
      if (disposition === "retry" && row.attempts <= retryDelays.length) {
        return view(store.finish(row, "retry", { reason, retryAt: now() + retryDelays[row.attempts - 1] }));
      }
      return view(store.finish(row, disposition === "retry" ? "failed" : disposition, { reason }));
    }
    return view(store.finish(row, "delivered", { reason: "provider_receipt_verified", receipt }));
  }

  return {
    get: (id, actor) => ({ ...view(read(id, actor)), history: store.history(id) }),
    list: (actor, offset, filters) => store.list(actor, offset, filters).map((row) => ({
      ...row, deliver_at: new Date(row.deliver_at).toISOString(),
    })),
    create(value, actor) {
      assertEditor(actor);
      shape(value, [...fields, "request_id"]);
      if (typeof value.request_id !== "string" || !uuid.test(value.request_id)) throw new SocialError(400, "Supply a draft request UUID.");
      const { row, reused } = store.create(value.request_id, approvedFields(value), actor, provider.digest);
      return { post: view(row), reused };
    },
    edit(id, value, actor) {
      assertEditor(actor);
      const row = read(id, actor);
      if (row.author !== actor.id) throw new SocialError(403, "Only the original author can edit a draft.");
      shape(value, [...fields, "expected_revision"]);
      const normalized = approvedFields(value);
      validateSchedule(normalized.deliver_at, now());
      return view(store.edit(id, revision(value.expected_revision), normalized, actor, provider.digest));
    },
    approve(id, value, actor) {
      assertApprover(actor);
      shape(value, ["expected_revision", "decision"]);
      if (value.decision !== "approve") throw new SocialError(400, "Send an explicit approval decision.");
      read(id, actor);
      return view(store.approve(id, revision(value.expected_revision), actor, provider.digest));
    },
    cancel(id, value, actor) {
      const row = read(id, actor);
      if (!actor.approve && row.author !== actor.id) throw new SocialError(403, "The author or an approver may cancel an unsent post.");
      shape(value, ["expected_revision"]);
      return view(store.cancel(id, revision(value.expected_revision), actor));
    },
    async verify(id, value, actor) {
      assertApprover(actor);
      shape(value, ["expected_revision"]);
      const row = read(id, actor);
      if (row.state !== "delivered" || row.revision !== revision(value.expected_revision) ||
          row.destination !== provider.digest || !row.provider_id) {
        throw new SocialError(409, "Select a delivered revision at the configured destination.");
      }
      const receipt = await provider.reconcile(row, row.provider_id);
      if (receipt.id !== row.provider_id || receipt.created !== row.provider_at) {
        throw new SocialError(409, "Delivery evidence changed at the provider.");
      }
      return { id, revision: row.revision, verified: true, checked_at: new Date(now()).toISOString() };
    },
    async reconcile(id, value, actor) {
      assertApprover(actor);
      shape(value, ["expected_revision", "status_id"]);
      const row = read(id, actor);
      if (row.state !== "needs_review" || row.revision !== revision(value.expected_revision) ||
          row.destination !== provider.digest) throw new SocialError(409, "The requested post does not currently allow receipt reconciliation.");
      const receipt = await provider.reconcile(row, value.status_id);
      return view(store.reconcile(id, row.revision, actor, receipt));
    },
    async process({ onlyDue = false } = {}) {
      if (!enabled || onlyDue && !store.hasWork()) return null;
      if (active) return active;
      active = assertActive().then(next).finally(() => { active = undefined; });
      return active;
    },
    pending: () => active,
  };
}
