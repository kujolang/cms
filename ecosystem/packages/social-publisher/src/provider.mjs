import { hash, json, origin, providerId, readBytes, SocialError } from "./contracts.mjs";

export class DeliveryError extends Error {
  constructor(disposition, reason) { super(reason); this.disposition = disposition; this.reason = reason; }
}

export function mastodonProvider({ baseUrl, token, accountId, account, fixture = false, fetchImpl = fetch }) {
  const host = origin(baseUrl, fixture ? "fixture" : "provider");
  if (typeof token !== "string" || !/^[A-Za-z0-9._~+-]{16,250}$/.test(token) ||
      typeof accountId !== "string" || !providerId.test(accountId) || typeof account !== "string" ||
      !/^[a-zA-Z0-9_]{1,50}$/.test(account)) throw new Error("Configure a scoped Mastodon credential and fixed account identity.");
  const destination = { provider: "mastodon", instance: host, account, account_id: accountId, simulated: fixture };
  const digest = hash(JSON.stringify(destination)).toString("hex");

  async function contact(path, body, idempotency) {
    let response;
    try {
      response = await fetchImpl(host + path, { method: body ? "POST" : "GET", redirect: "error",
        signal: AbortSignal.timeout(5000), headers: {
          authorization: "Bearer " + token,
          ...(body && { "content-type": "application/json", "idempotency-key": idempotency }),
        }, body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new DeliveryError(body ? "needs_review" : "retry", body ? "provider_outcome_unknown" : "provider_check_unavailable"); }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 429) throw new DeliveryError("retry", "provider_rate_limited");
      if ([401, 403].includes(response.status)) throw new DeliveryError("failed", "provider_account_unauthorized");
      if (body && response.status >= 500) throw new DeliveryError("needs_review", "provider_outcome_unknown");
      if (response.status >= 500) throw new DeliveryError("retry", "provider_check_unavailable");
      throw new DeliveryError("failed", "provider_request_rejected");
    }
    try { return json(await readBytes(response.body, 128 * 1024)); }
    catch { throw new DeliveryError(body ? "needs_review" : "retry", "provider_response_unavailable"); }
  }
  async function authorize() {
    const result = await contact("/api/v1/accounts/verify_credentials");
    if (result?.id !== accountId || result.username !== account || result.acct !== account) {
      throw new DeliveryError("failed", "provider_account_mismatch");
    }
  }
  function receipt(result, draft, expectedId) {
    let url;
    try { url = result?.url === null ? null : new URL(result?.url); }
    catch { throw new DeliveryError("needs_review", "provider_receipt_invalid"); }
    const created = Date.parse(result.created_at ?? "");
    if (!providerId.test(result.id ?? "") || expectedId && result.id !== expectedId ||
        result.account?.id !== accountId || result.visibility !== draft.visibility || !Number.isFinite(created) ||
        url && (url.origin !== host || url.username || url.password || url.hash ||
          url.href.length > 1500 || !url.pathname.endsWith("/" + result.id))) {
      throw new DeliveryError("needs_review", "provider_receipt_invalid");
    }
    return { id: result.id, url: url?.href ?? null, created };
  }
  return {
    destination, digest,
    async deliver(draft, assertActive) {
      await authorize();
      await assertActive();
      const result = await contact("/api/v1/statuses", { status: draft.text, spoiler_text: draft.warning, visibility: draft.visibility },
        "kujo-social-" + draft.id + "-r" + draft.revision);
      const verified = receipt(result, draft);
      if (verified.created < draft.last_attempt_at - 5000) throw new DeliveryError("needs_review", "provider_receipt_older_than_attempt");
      try {
        const source = await contact("/api/v1/statuses/" + verified.id + "/source");
        if (source.id !== verified.id || source.text !== draft.text || source.spoiler_text !== draft.warning) throw new Error("Status source conflict.");
      } catch { throw new DeliveryError("needs_review", "provider_source_unconfirmed"); }
      return verified;
    },
    async reconcile(draft, statusId) {
      if (typeof statusId !== "string" || !providerId.test(statusId)) throw new SocialError(400, "Use a numeric provider status ID.");
      try {
        await authorize();
        const status = await contact("/api/v1/statuses/" + statusId);
        const source = await contact("/api/v1/statuses/" + statusId + "/source");
        const observed = receipt(status, draft, statusId);
        if (source.id !== statusId || source.text !== draft.text || source.spoiler_text !== draft.warning ||
            !draft.last_attempt_at || observed.created < draft.last_attempt_at - 5000 ||
            observed.created > draft.last_attempt_at + 60_000) {
          throw new SocialError(409, "The provider status does not match the approved delivery attempt.");
        }
        return observed;
      } catch (error) {
        if (error instanceof SocialError) throw error;
        throw new SocialError(503, "The provider did not verify the linked delivery receipt.");
      }
    },
  };
}
