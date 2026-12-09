import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { campaignLink, campaignReport, serviceOrigin, validateCampaign } from "./index.mjs";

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
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  if (body) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = "campaign-" + createHash("sha256").update(JSON.stringify([path, body])).digest("hex");
  }
  const response = await fetch(origin + path, {
    method: body ? "POST" : "GET", headers, ...(body && { body: JSON.stringify(body) }),
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (missing && response.status === 404) return null;
    throw new Error(`CMS returned HTTP ${response.status}`);
  }
  const result = await response.json();
  if (result.ok !== true || !result.data) throw new Error("Invalid CMS response");
  return result.data;
}

const [command, file, argument, ...extra] = process.argv.slice(2);
try {
  if (!file || !argument || extra.length) {
    throw new Error("Usage: npm run cli -- link CAMPAIGN.json SITE_ORIGIN | report CAMPAIGN.json ANALYTICS.json | save CAMPAIGN.json CMS_ORIGIN");
  }
  const campaign = validateCampaign(await read(file, 65536));
  let result;
  if (command === "link") {
    result = { url: campaignLink(campaign, argument) };
  } else if (command === "report") {
    result = campaignReport(campaign, await read(argument, 1024 * 1024));
  } else if (command === "save") {
    const origin = serviceOrigin(argument);
    const token = process.env.CMS_API_TOKEN;
    if (!token) throw new Error("CMS_API_TOKEN is required");
    const target = await cms(origin, "/v1/entries/by-slug" + campaign.landing, { missing: true });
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
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
