import { baseOrigin, ControlError, json, object, readBytes, automationSummary } from "./contracts.mjs";

const viewStatus = Object.freeze([400, 401, 403, 404, 409, 422, 429]);
const hasPermission = (permissions, value) => Array.isArray(permissions) && permissions.some((permission) =>
  permission === "*" || permission === value || typeof permission === "string" && permission.endsWith(".*") && value.startsWith(permission.slice(0, -1)));

export function gateway({ cmsOrigin, fetchImpl = fetch }) {
  const root = baseOrigin(cmsOrigin);
  async function request(path, session, body) {
    try {
      const response = await fetchImpl(root + path, { method: body ? "POST" : "GET", redirect: "error",
        signal: AbortSignal.timeout(5000), headers: { ...(session && { "x-cms-session": session }), ...(body && { "content-type": "application/json" }) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new ControlError(viewStatus.includes(response.status) ? response.status : 503, "CMS did not allow or complete the operation.");
      }
      const result = json(await readBytes(response.body, 1024 * 1024));
      if (result?.ok !== true || !object(result.data)) throw new Error("Noncanonical CMS response.");
      return result.data;
    } catch (error) {
      if (error instanceof ControlError && error.message.startsWith("CMS did not")) throw error;
      throw new ControlError(503, "CMS gateway unavailable.");
    }
  }

  async function requireActive() {
    const { plugins } = await request("/v1/extensions/catalog");
    if (!Array.isArray(plugins)) throw new ControlError(503, "CMS extension catalog unavailable.");
    if (!plugins.some((item) => item?.status === "active" && item.manifest?.key === "agent_control_center")) {
      throw new ControlError(404, "Agent Control Center is inactive.");
    }
  }

  return {
    requireActive,
    async operator(session) {
      const result = await request("/v1/auth/me", session);
      const actor = result.user;
      if (result.authenticated !== true || actor?.status !== "active" || !Number.isSafeInteger(actor.id) ||
          actor.id < 1 || !hasPermission(actor.permissions, "admin.plugins")) throw new ControlError(403, "CMS extension operator permission required.");
      return { id: actor.id, may_approve: hasPermission(actor.permissions, "admin.settings") };
    },
    async capability(name, session) {
      try {
        const capability = await request("/v1/abilities/" + name, session);
        const definition = capability.definition;
        const digest = capability.definition_digest;
        if (capability.name !== name || definition?.schema !== "kujo.ability/v1" ||
            !/^kujo\.[a-zA-Z0-9._-]{1,180}$/.test(definition.id ?? "") ||
            !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/.test(definition.version ?? "") ||
            !/^(?:sha256:)?[a-f0-9]{64}$/.test(digest ?? "")) throw new Error("Invalid native capability descriptor.");
        return { name, id: definition.id, version: definition.version, definition_digest: digest,
          enabled: capability.enabled === true, requires_approval: capability.annotations?.requires_confirmation === true };
      } catch { return { name, enabled: false, status: "unavailable" }; }
    },
    async approve(link, session) {
      const current = await this.capability(link.ability, session);
      if (!current.enabled || !current.requires_approval) throw new ControlError(409, "The linked CMS Ability is unavailable for approval.");
      await requireActive();
      const result = await request("/v1/abilities/" + link.ability + "/approvals", session, { invocation_id: link.invocation_id });
      if (result.invocation_id !== link.invocation_id || !/^approval-[a-f0-9]{32}$/.test(result.approval_id ?? "") ||
          !Number.isSafeInteger(result.expires_at_ms)) throw new ControlError(503, "CMS did not return the linked approval.");
      return { invocation_id: result.invocation_id, approval_id: result.approval_id, expires_at_ms: result.expires_at_ms };
    },
    async automation(session) {
      const result = await request("/v1/abilities/" + automationSummary + "/run", session, { input: {} });
      const receipt = result.receipt;
      const counts = Object.fromEntries(["queued", "pending_approval", "completed", "failed"].map((key) => [key, result.result?.[key]]));
      if (result.ability !== automationSummary || receipt?.status !== "succeeded" ||
          !/^kujo\.plugin\.automation\.[a-z._-]+$/.test(receipt.ability_id ?? "") ||
          !/^[A-Za-z0-9_.:-]{1,160}$/.test(receipt.receipt_id ?? "") ||
          Object.values(counts).some((value) => !Number.isSafeInteger(value) || value < 0)) {
        throw new ControlError(503, "CMS returned an invalid Automation receipt.");
      }
      return { counts, receipt: { id: receipt.receipt_id, ability_id: receipt.ability_id, status: receipt.status } };
    },
  };
}
