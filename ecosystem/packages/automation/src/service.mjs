import { AutomationError, uuid } from "./contracts.mjs";

const delays = [5000, 30_000, 120_000];

function findings(entry) {
  return [
    ...(!entry.excerpt.trim() ? ["missing_excerpt"] : []),
    ...(entry.title.length > 60 ? ["long_title"] : []),
    ...(!String(entry.metadata.seo_description ?? entry.metadata.description ?? "").trim() ? ["missing_description"] : []),
  ];
}
function view(row) {
  return { id: row.id, event_id: row.event_id, entry_id: row.entry_id, trigger: row.trigger, rule: row.rule,
    action: row.action, state: row.state, version: row.version, approved_by: row.actor,
    attempts: row.attempts, report: row.report ? JSON.parse(row.report) : null,
    updated_at: row.updated_at };
}

export function automationService({ rules, store, cms, dispatch, now }) {
  let working;
  const read = (id) => {
    const row = store.get(id);
    if (!row) throw new AutomationError(404, "Automation run not found.");
    return row;
  };

  async function runClaim(row) {
    const entry = await cms.entry(row.entry_id);
    const marker = entry.metadata.kujo_automation_review;
    if (row.state === "applying") {
      if (row.action !== "propose_review_marker" || row.trigger !== "entry.created" || !row.actor || !row.version) {
        throw new AutomationError(409, "Automation apply guard denied.");
      }
      if (marker?.run_id === row.id && marker.state === "needs_review") {
        return { state: "completed", details: "confirmed_prior_write" };
      }
      if (entry.version !== row.version || entry.status !== "draft" || entry.slug !== row.slug ||
          entry.type !== row.content_type || marker !== undefined) {
        throw new AutomationError(409, "The approved draft version or review marker changed.");
      }
      const applied = await cms.markReview(entry, row.id);
      return { state: "completed", report: { ...JSON.parse(row.report), applied_version: applied.version }, details: "metadata_written" };
    }

    if (entry.slug !== row.slug || entry.type !== row.content_type || entry.status !== row.entry_status) {
      return { state: "skipped", details: "event_no_longer_matches_entry" };
    }
    const previous = row.trigger === "entry.updated" && uuid.test(marker?.run_id ?? "") ? store.get(marker.run_id) : null;
    if (previous?.entry_id === entry.id && previous.report && JSON.parse(previous.report).applied_version === entry.version) {
      return { state: "skipped", details: "automation_originated_update" };
    }
    const issues = findings(entry);
    const report = { issues };
    if (row.action === "dispatch_review") {
      if (!dispatch) throw new AutomationError(503, "Configured Dispatch runner is unavailable.");
      report.dispatch = await dispatch(row.id, issues);
    }
    const proposal = row.action === "propose_review_marker" && issues.length > 0 && marker === undefined;
    if (proposal) report.proposed_change = { field: "kujo_automation_review", state: "needs_review" };
    return { state: proposal ? "awaiting_approval" : "completed", version: entry.version, report };
  }

  async function processOne() {
    if (!store.hasDue() || !(await cms.active())) return null;
    const row = store.claim();
    if (!row) return null;
    let outcome;
    try {
      outcome = await runClaim(row);
    } catch (error) {
      const status = error instanceof AutomationError ? error.status : 503;
      if (status >= 500 && row.attempts <= delays.length) {
        outcome = { state: row.state === "applying" ? "approved" : "queued",
          retryAt: now() + delays[row.attempts - 1], details: "upstream_retry" };
      } else {
        const details = status === 409 ? "state_conflict" : status >= 500 ? "retries_exhausted" : "resource_unavailable";
        outcome = { state: "failed", details };
      }
    }
    const { state, ...result } = outcome;
    store.finish(row, state, result);
    return view(read(row.id));
  }

  const mismatch = (rule,event) => [
    ...(rule.trigger !== event.type ? ["trigger"] : []),
    ...(rule.conditions.content_type && rule.conditions.content_type !== event.content_type ? ["content_type"] : []),
    ...(rule.conditions.status && rule.conditions.status !== event.status ? ["status"] : []),
  ];
  const matches = event => rules.filter(rule=>mismatch(rule,event).length===0);
  return {
    preview: event => ({ matches: matches(event).map(({key,action}) => ({key, action, requires_review: action === "propose_review_marker"})),
      ...(event.explain && { unmatched:rules.flatMap(rule=>{
        const reasons=mismatch(rule,event);
        return reasons.length ? [{key:rule.key,reasons}] : [];
      }) }) }),
    enqueue: event => store.add(event, matches(event)),
    read: (id) => ({ ...view(read(id)), history: store.history(id) }),
    decide: (id, decision, version, actor) => view(store.decide(id, decision, version, actor)),
    async tick() {
      if (working) return working;
      working = processOne().finally(() => { working = undefined; });
      return working;
    },
    drain: () => working,
  };
}
