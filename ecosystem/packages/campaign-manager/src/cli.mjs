import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { cmsLanding, campaignLink, campaignReport, serviceOrigin, validateCampaign } from "./index.mjs";
import { compareCampaignReports, liveCampaignReport } from "./analytics.mjs";
import { fetchJson } from "./http.mjs";

async function read(path, maximum) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Expected a regular file");
    const buffer = Buffer.alloc(maximum + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset === buffer.length) throw new Error("Configuration exceeds supported size");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset)));
  } finally { await file.close(); }
}

async function cms(origin, path, options = {}) {
  const { body, token, missing = false } = options;
  const headers = { Accept: "application/json", Connection: "close" };
  if (token) headers.Authorization = "Bearer " + token;
  if (body) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = "campaign-" + createHash("sha256").update(JSON.stringify([path, body])).digest("hex");
  }
  const { status, data: result } = await fetchJson(origin + path, {
    method: body ? "POST" : "GET", headers, ...(body && { body: JSON.stringify(body) }),
    maxBytes: 4 * 1024 * 1024, signal: AbortSignal.timeout(10000),
  });
  if (status < 200 || status >= 300) {
    if (missing && status === 404) return null;
    throw new Error(`CMS returned HTTP ${status}`);
  }
  if (result?.ok !== true || !result.data) throw new Error("Invalid CMS response");
  return result.data;
}

const usage = "Usage: npm run cli -- link CAMPAIGN.json SITE_ORIGIN | report CAMPAIGN.json ANALYTICS.json | save CAMPAIGN.json CMS_ORIGIN\n" +
  "       npm run cli -- report-live CAMPAIGN.json [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--format json|csv]\n" +
  "       npm run cli -- compare-live CAMPAIGN.json --from DAY --to DAY --compare-from DAY --compare-to DAY";
const [command, file, ...options] = process.argv.slice(2);
try {
  if (command === "--help" || command === "-h") {
    console.log(usage);
    process.exit(0);
  }
  if (!file || (!["report-live", "compare-live"].includes(command) && options.length !== 1)) throw new Error(usage);
  const [argument] = options;
  const campaign = validateCampaign(await read(file, 65536));
  let result;
  if (command === "link") {
    result = { url: campaignLink(campaign, argument) };
  } else if (command === "report") {
    result = campaignReport(campaign, await read(argument, 1024 * 1024));
  } else if (command === "report-live" || command === "compare-live") {
    const comparison = command === "compare-live";
    const shared = { type: "string", multiple: true };
    const { values } = parseArgs({ args: options, options: {
      from: shared, to: shared, ...(comparison ? { "compare-from": shared, "compare-to": shared } : { format: shared }),
    } });
    if (Object.values(values).some(entries => entries.length > 1)) throw new Error("Supply each report option at most once");
    const format = values.format?.[0] ?? "json";
    if (!["json", "csv"].includes(format)) throw new Error("Select report format json or csv");
    const origin = process.env.CAMPAIGN_ANALYTICS_ORIGIN;
    if (!origin) throw new Error("CAMPAIGN_ANALYTICS_ORIGIN is required");
    const scope = {
      origin, bearer: process.env.ANALYTICS_REPORT_BEARER, from: values.from?.[0], to: values.to?.[0],
    };
    result = comparison ? await compareCampaignReports(campaign, {
      ...scope, compareFrom: values["compare-from"]?.[0], compareTo: values["compare-to"]?.[0],
    }) : await liveCampaignReport(campaign, scope);
    if (format === "csv") {
      const scope = [result.campaign, result.from, result.to, result.available_from, result.truncated];
      const totals = ["total", ...scope, "", result.landings, result.conversions];
      const rows = result.days.map(row => ["day", ...scope, row.day, row.landings, row.conversions]);
      result = ["kind,campaign,from,to,available_from,truncated,day,landings,conversions",
        totals.join(","), ...rows.map(row => row.join(","))].join("\n");
    }
  } else if (command === "save") {
    const origin = serviceOrigin(argument);
    const token = process.env.CMS_API_TOKEN;
    if (!token) throw new Error("CMS_API_TOKEN is required");
    const target = await cms(origin, "/v1/entries/by-slug" + cmsLanding(campaign), { missing: true });
    if (!target || target.status !== "published") throw new Error("Campaign landing entry must be published");
    const candidate = await cms(origin, "/v1/entries/by-slug/campaign/" + campaign.key, { token, missing: true });
    if (candidate) {
      const meta = JSON.parse(candidate.meta_json);
      if (candidate.status !== "draft" || !isDeepStrictEqual(meta.campaign, campaign)) {
        throw new Error("Campaign key is already in use with different content");
      }
      result = { id: candidate.id, state: "unchanged" };
    } else {
      const row = await cms(origin, "/v1/entries", { token, body: {
        content_type_key: "campaign", slug: campaign.key, title: campaign.name,
        status: "draft", body: "Private campaign plan", meta: { campaign },
      } });
      result = { id: row.id, state: "created" };
    }
  } else throw new Error("Unknown campaign command");
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
