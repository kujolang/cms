const label = /^[a-z0-9][a-z0-9_-]{0,39}$/u;
const landing = /^\/(?:articles?|pages?)\/[a-z0-9][a-z0-9_-]{1,127}$/u;
const fields = new Set(["key", "name", "landing", "source", "medium", "content", "conversion_event", "parameters"]);

export function validateCampaign(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !fields.has(key))) {
    throw new TypeError("Invalid campaign definition");
  }
  for (const field of ["key", "source", "medium", "conversion_event"]) {
    if (typeof raw[field] !== "string" || !label.test(raw[field])) throw new TypeError(`Invalid campaign ${field}`);
  }
  if (raw.content !== undefined && (typeof raw.content !== "string" || !label.test(raw.content))) throw new TypeError("Invalid campaign content tag");
  if (typeof raw.name !== "string" || raw.name.trim() !== raw.name || raw.name.length < 2 ||
      raw.name.length > 100 || /[\u0000-\u001f\u007f]/u.test(raw.name)) throw new TypeError("Invalid campaign name");
  if (typeof raw.landing !== "string" || !landing.test(raw.landing)) throw new TypeError("Select a published CMS article or page path");
  if (raw.parameters !== undefined) {
    const params = raw.parameters;
    if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length > 8 ||
        Object.entries(params).some(([key,value]) => !/^(?:lang|locale|category|variant|ref|page|plan|tab)$/u.test(key) ||
          typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/u.test(value))) {
      throw new TypeError("Use public landing parameters only. Tracking tags belong to the campaign.");
    }
  }
  if (raw.conversion_event === "page_view") throw new TypeError("Conversion event must differ from page_view");
  return raw;
}

export function serviceOrigin(value) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new TypeError("Provide a single HTTPS origin or loopback HTTP origin");
  return url.origin;
}

export function campaignLink(raw, site) {
  const campaign = validateCampaign(raw);
  const url = new URL(campaign.landing, serviceOrigin(site));
  for (const [key,value] of Object.entries(campaign.parameters ?? {})) url.searchParams.set(key,value);
  url.searchParams.set("utm_source", campaign.source);
  url.searchParams.set("utm_medium", campaign.medium);
  url.searchParams.set("utm_campaign", campaign.key);
  if (campaign.content) url.searchParams.set("utm_content", campaign.content);
  return url.href;
}

export function cmsLanding(raw) {
  return validateCampaign(raw).landing.replace(/^\/(article|page)s\//u, "/$1/");
}

export function utcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) return NaN;
  return time / 86_400_000;
}

export function campaignReport(raw, report) {
  const campaign = validateCampaign(raw);
  if (!Array.isArray(report?.rows) || report.rows.length > 200 || typeof report.truncated !== "boolean") {
    throw new TypeError("Use an aggregate Analytics report");
  }
  const days = new Map();
  let landings = 0;
  let conversions = 0;
  for (const row of report.rows) {
    if (row?.campaign !== campaign.key) continue;
    if (!Number.isInteger(utcDay(row.day)) ||
        !Number.isSafeInteger(row.count) || row.count <= 0) throw new TypeError("Invalid Analytics count");
    const totals = days.get(row.day) ?? { day: row.day, landings: 0, conversions: 0 };
    if (row.event === "page_view" && row.path === campaign.landing) {
      totals.landings += row.count;
      landings += row.count;
    }
    if (row.event === campaign.conversion_event) {
      totals.conversions += row.count;
      conversions += row.count;
    }
    if (totals.landings || totals.conversions) days.set(row.day, totals);
  }
  if (!Number.isSafeInteger(landings) || !Number.isSafeInteger(conversions)) throw new TypeError("Campaign counts exceed supported integer range");
  return { campaign: campaign.key, landings, conversions, truncated: report.truncated, days: [...days.values()].sort((a,b) => a.day.localeCompare(b.day)) };
}
