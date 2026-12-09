import { fetchJson } from "./http.mjs";

const actions = new Map([
  ["role.create", "Access policy changed"],
  ["role.update", "Access policy changed"],
  ["token.create", "API credential changed"],
  ["token.rotate", "API credential changed"],
  ["token.update", "API credential changed"],
  ["token.deactivate", "API credential changed"],
  ["registration.update", "Registration policy changed"],
  ["user.create", null],
  ["user.update", null],
  ["identity.provider.exchange", null],
  ["identity.provider.resolve", null],
  ["identity.session.create", null],
  ["identity.session.revoke", null],
  ["extension.package.upload", null],
  ["plugin.create", null],
  ["plugin.package.install", null],
  ["theme.package.install", null],
]);
const limit = 100;
const epochSeconds = /^\d{1,11}(?:\.\d{1,9})?$/u;
const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

function recordedTime(value) {
  if (typeof value !== "string") return null;
  const instant = epochSeconds.test(value) ? Number(value) * 1000 : utcTimestamp.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

export async function securityActivity(base, token) {
  const partial = status => ({ status, sampled: 0, more_available: false, records: [] });
  if (!base) return partial("unconfigured");
  try {
    const { status, data } = await fetchJson(base + "/v1/activity?limit=" + limit, {
      headers: { Authorization: "Bearer " + token }, maxBytes: 64 * 1024,
    });
    if (status === 403) return partial("denied");
    if (status !== 200 || !Array.isArray(data?.records) || data.records.length > limit) return partial("unavailable");
    const records = [];
    for (const row of data.records) {
      if (!actions.has(row?.action) || !Number.isInteger(row.status) || row.status < 100 || row.status > 599) continue;
      const time = recordedTime(row.time);
      if (time) records.push({ time, action: row.action, status: row.status });
    }
    return { status: "available", sampled: data.records.length,
      more_available: Number.isSafeInteger(data.next_before) && data.next_before > 0, records };
  } catch {
    return partial("unavailable");
  }
}

export function activityAlerts(activity) {
  if (activity.status === "unavailable") return [
    { code: "security_activity_unavailable", severity: "medium", summary: "The configured Activity Log could not be read." },
  ];
  return activity.records.filter(record => actions.get(record.action) && record.status >= 200 && record.status < 300)
    .map(({ action, time }) => ({ code: action, severity: "notice", summary: actions.get(action), time }));
}
