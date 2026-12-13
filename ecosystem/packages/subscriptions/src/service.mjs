import { localId, origin, parse, readBytes, SubscriptionError } from "./contracts.mjs";
import { terminal } from "./store.mjs";

const retryWindow = 23 * 60 * 60 * 1000;

export function membershipsBridge({ site, key, fetchImpl = fetch }) {
  const base = origin(site);
  return async (record) => {
    const response = await fetchImpl(base + "/v1/integrations/subscriptions/" + record.id, {
      method: "PUT", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ subject: record.subject, tier: record.paid_tier, revision: record.revision,
        active_until: record.active_until === null ? null : new Date(record.active_until).toISOString() }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("Memberships declined the entitlement revision.");
    }
    const confirmation = parse(await readBytes(response.body, 8192));
    if (confirmation?.revision !== record.revision || confirmation.stale !== false || typeof confirmation.active !== "boolean") {
      throw new Error("Memberships did not confirm the entitlement revision.");
    }
  };
}

export function billingService({ book, store, provider, membership, now }) {
  const inFlight = new Map();
  let pending = 0;
  function serialized(id, work) {
    if (pending >= 128) throw new SubscriptionError("Subscription processing is busy.", 503);
    pending += 1;
    const next = (inFlight.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    inFlight.set(id, next);
    return next.finally(() => {
      pending -= 1;
      if (inFlight.get(id) === next) inFlight.delete(id);
    });
  }
  function existing(id) {
    if (typeof id !== "string" || !localId.test(id)) throw new SubscriptionError("Use a valid subscription reference.");
    const found = store.get(id);
    if (!found) throw new SubscriptionError("Subscription not found.", 404);
    return found;
  }
  function details(row) {
    return {
      subscription_id: row.id, subject: row.subject, plan: row.plan, state: row.provider_state,
      cancel_at_period_end: Boolean(row.canceling), entitled_tier: row.paid_tier,
      active_until: row.active_until === null ? null : new Date(row.active_until).toISOString(),
      entitled: row.active_until !== null && row.active_until > now(),
      membership_delivery: row.revision === 0 ? "not_requested" : row.revision === row.delivered ? "delivered" : "pending",
      ...(row.checkout_url && { checkout_url: row.checkout_url }),
    };
  }
  async function deliver(row) {
    if (row.revision > row.delivered) {
      try {
        await membership(row);
        store.delivered(row.id, row.revision);
      } catch {
        // A later webhook replay or an operator reconciliation retries the same durable revision.
      }
    }
    return store.get(row.id);
  }
  async function snapshot(row, value, eventId) {
    if (terminal.has(row.provider_state)) return deliver(row);
    if (value.reference !== row.id || row.provider_id && value.id !== row.provider_id ||
        !row.provider_id && value.plan.key !== row.initial_plan) {
      throw new SubscriptionError("The provider subscription does not match the authorized checkout.", 409);
    }
    const paid = await provider.paidPeriod(value);
    return deliver(store.observe(row.id, value, paid, eventId));
  }
  async function checkoutStatus(row, session, eventId) {
    row = store.saveCheckout(row.id, session);
    if (terminal.has(row.provider_state)) return deliver(row);
    if (session.status === "complete") return snapshot(row, await provider.getSubscription(session.provider_id), eventId);
    return row;
  }
  async function reconcileRow(row) {
    if (row.provider_id && !terminal.has(row.provider_state)) return snapshot(row, await provider.getSubscription(row.provider_id));
    if (!row.provider_id && row.session_id && !terminal.has(row.provider_state)) {
      return checkoutStatus(row, await provider.checkout(row.session_id, row.id));
    }
    return deliver(row);
  }
  async function startRow(row) {
    row = existing(row.id);
    if (row.session_id || terminal.has(row.provider_state)) return details(await reconcileRow(row));
    if (now() - row.created_at >= retryWindow) throw new SubscriptionError("Review the unconfirmed Checkout in Stripe before creating another.", 409);
    return details(await checkoutStatus(row, await provider.start(row.id, book.plans.get(row.initial_plan))));
  }
  function detailsForEnrollment(anchor, row, record = details(row)) {
    return { ...record, enrollment_id: anchor, generation: row.generation };
  }

  return {
    read: (id) => details(existing(id)),
    enrollment(anchor) {
      const row = store.enrollment(anchor);
      if (!row) throw new SubscriptionError("Enrollment not found.", 404);
      return detailsForEnrollment(anchor, row);
    },
    async enroll(anchor, data) {
      if (!localId.test(anchor) || !Number.isSafeInteger(data.subject) || data.subject < 1 ||
          !book.plans.has(data.plan) || !Number.isSafeInteger(data.generation) || data.generation < 1) {
        throw new SubscriptionError("Use a valid member, plan and enrollment generation.");
      }
      const row = store.attemptEnrollment(anchor, data, now());
      const record = await serialized(row.id, () => startRow(row));
      return detailsForEnrollment(anchor, row, record);
    },
    async start(data) {
      if (typeof data.request_id !== "string" || !localId.test(data.request_id) ||
          !Number.isSafeInteger(data.subject) || data.subject < 1 || !book.plans.has(data.plan)) {
        throw new SubscriptionError("Use a request UUID, valid member ID and configured plan.");
      }
      return serialized(data.request_id, () => startRow(store.attempt(data, now())));
    },
    async reconcile(id) {
      existing(id);
      return serialized(id, async () => details(await reconcileRow(existing(id))));
    },
    async webhook(raw, signature) {
      const event = await provider.event(raw, signature);
      if (!event) return { accepted: true };
      const found = event.provider_id ? store.byProvider(event.provider_id) :
        typeof event.reference === "string" && localId.test(event.reference) ? store.get(event.reference) : null;
      if (!found) return { accepted: true };
      return serialized(found.id, async () => {
        const row = existing(found.id);
        const prior = store.event(event.id);
        if (prior) {
          if (prior.subscription_id !== row.id) throw new SubscriptionError("Conflicting signed event reference.", 409);
          await deliver(row);
          return { accepted: true, replay: true };
        }
        if (terminal.has(row.provider_state)) {
          await deliver(row);
          return { accepted: true, replay: true };
        }
        if (event.session_id) {
          if (row.session_id && row.session_id !== event.session_id) throw new SubscriptionError("Signed Checkout reference conflicts.", 409);
          await checkoutStatus(row, await provider.checkout(event.session_id, row.id), event.id);
        } else {
          await snapshot(row, await provider.getSubscription(event.provider_id), event.id);
        }
        return { accepted: true };
      });
    },
    async mutate(id, operation, data) {
      existing(id);
      if (typeof data.request_id !== "string" || !localId.test(data.request_id)) throw new SubscriptionError("Use a request UUID.");
      const desired = operation === "change" ? book.plans.get(data.plan) : null;
      if (operation === "change" && !desired) throw new SubscriptionError("Unknown target plan.");
      return serialized(id, async () => {
        const row = existing(id);
        if (terminal.has(row.provider_state)) {
          if (operation === "cancel") return details(await deliver(row));
          throw new SubscriptionError("A terminal subscription cannot change plans.", 409);
        }
        if (!row.provider_id) throw new SubscriptionError("The subscription checkout is not complete.", 409);
        const value = await provider.getSubscription(row.provider_id);
        if (value.reference !== row.id) throw new SubscriptionError("Provider subscription ownership changed.", 409);
        const reached = operation === "cancel" ? value.canceling || value.state === "canceled" : value.plan.key === desired.key;
        if (!reached && (value.state !== "active" || value.canceling ||
            desired && (desired.currency !== value.plan.currency || desired.interval !== value.plan.interval))) {
          throw new SubscriptionError("Only an active subscription may schedule this operation. Plan changes preserve currency and billing interval.", 409);
        }
        const entry = store.reserve(id, data.request_id, operation, desired?.key ?? "", now());
        if (entry.complete) return details(await snapshot(row, value));
        if (!reached && now() - entry.created_at >= retryWindow) throw new SubscriptionError("Review this change in Stripe before retrying.", 409);
        const action = reached ? value : desired ? await provider.change(value, desired, data.request_id) :
          await provider.cancel(value, data.request_id);
        if (operation === "cancel" ? !action.canceling && action.state !== "canceled" : action.plan.key !== desired.key) {
          throw new SubscriptionError("Stripe did not confirm the requested subscription change.", 502);
        }
        const saved = await snapshot(row, action);
        store.finish(data.request_id);
        return details(saved);
      });
    },
  };
}
