import { isDeepStrictEqual } from "node:util";
import { fetchJson } from "./http.mjs";
import { serviceOrigin, validateCampaign } from "./index.mjs";

const dayMs = 86_400_000;
const windowDays = 90;

function utcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) return NaN;
  return time / dayMs;
}

async function breakdown(origin, bearer, range, filters) {
  const url = new URL("/v1/report/breakdown", origin);
  url.search = new URLSearchParams({ ...range, ...filters, group: "day", limit: String(windowDays) });
  const { status, data } = await fetchJson(url, {
    headers: { Authorization: "Bearer " + bearer }, maxBytes: 32768,
  });
  if (status !== 200) throw new Error(`Analytics returned HTTP ${status}`);

  const first = utcDay(data?.from), last = utcDay(data?.to), retained = utcDay(data?.available_from);
  if (data?.group !== "day" || !isDeepStrictEqual(data.filters, filters) ||
      !Number.isInteger(first) || !Number.isInteger(last) || !Number.isInteger(retained) ||
      last < first || last - first >= windowDays ||
      (range.from && data.from !== range.from) || (range.to && data.to !== range.to) ||
      !Array.isArray(data.rows) || data.rows.length > windowDays || data.next_offset !== undefined ||
      !Number.isSafeInteger(data.total) || data.total < 0) {
    throw new Error("Analytics did not return a complete, scoped daily breakdown");
  }
  const counts = new Map();
  let total = 0;
  for (const row of data.rows) {
    const day = utcDay(row?.value);
    if (!Number.isInteger(day) || day < Math.max(first, retained) || day > last ||
        counts.has(row.value) || !Number.isSafeInteger(row.count) || row.count <= 0) {
      throw new Error("Analytics returned an invalid daily count");
    }
    counts.set(row.value, row.count);
    total += row.count;
  }
  if (!Number.isSafeInteger(total) || total !== data.total) {
    throw new Error("Analytics daily counts differ from the scoped total");
  }
  return { from: data.from, to: data.to, available_from: data.available_from, counts, total };
}

export async function liveCampaignReport(rawCampaign, { origin, bearer, from, to }) {
  const campaign = validateCampaign(rawCampaign);
  const base = serviceOrigin(origin);
  if (typeof bearer !== "string" || !/^[\x21-\x7e]{32,512}$/u.test(bearer)) {
    throw new Error("Configure a dedicated ANALYTICS_REPORT_BEARER");
  }
  const first = utcDay(from), last = utcDay(to);
  if ((from !== undefined && !Number.isInteger(first)) || (to !== undefined && !Number.isInteger(last)) ||
      (from && to && (last < first || last - first >= windowDays))) {
    throw new Error("Select up to 90 UTC days in YYYY-MM-DD format");
  }
  const range = { ...(from && { from }), ...(to && { to }) };
  const [landings, conversions] = await Promise.all([
    breakdown(base, bearer, range, { campaign: campaign.key, event: "page_view", path: campaign.landing }),
    breakdown(base, bearer, range, { campaign: campaign.key, event: campaign.conversion_event }),
  ]);
  if (landings.from !== conversions.from || landings.to !== conversions.to ||
      landings.available_from !== conversions.available_from) {
    throw new Error("Analytics reporting window changed; retry the same campaign");
  }
  const days = [...new Set([...landings.counts.keys(), ...conversions.counts.keys()])].sort();
  return {
    campaign: campaign.key, from: landings.from, to: landings.to, available_from: landings.available_from,
    landings: landings.total, conversions: conversions.total, truncated: landings.from < landings.available_from,
    days: days.map(day => ({ day, landings: landings.counts.get(day) ?? 0, conversions: conversions.counts.get(day) ?? 0 })),
  };
}
