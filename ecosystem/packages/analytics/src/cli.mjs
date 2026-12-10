import { parseArgs } from "node:util";
import { fetchJson, origin } from "./http.mjs";

const usage = "Usage: npm run cli -- report ANALYTICS_ORIGIN\n" +
  "       npm run cli -- breakdown ANALYTICS_ORIGIN [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--group day|event|path|campaign|referrer] [--event EVENT] [--campaign KEY] [--path PAGE_PATH] [--referrer DOMAIN] [--fill-days true] [--limit N] [--offset N]";
try {
  const [command, value, ...args] = process.argv.slice(2);
  if (command === "--help" || command === "-h") {
    console.log(usage);
    process.exit(0);
  }
  if (!["report", "breakdown"].includes(command) || !value || (command === "report" && args.length)) throw new Error(usage);
  const token = process.env.ANALYTICS_REPORT_BEARER || process.env.ANALYTICS_ADMIN_BEARER;
  if (!token) throw new Error("ANALYTICS_REPORT_BEARER or ANALYTICS_ADMIN_BEARER is required");
  const url = new URL(command === "report" ? "/v1/report" : "/v1/report/breakdown", origin(value));
  if (command === "breakdown") {
    const options = Object.fromEntries(["from", "to", "group", "event", "campaign", "path", "referrer", "fill-days", "limit", "offset"].map(key => [key, { type: "string", multiple: true }]));
    const { values } = parseArgs({ args, options });
    for (const [key, valuesForKey] of Object.entries(values)) {
      if (valuesForKey.length !== 1) throw new Error(`Pass --${key} once`);
      url.searchParams.set(key === "fill-days" ? "fill_days" : key, valuesForKey[0]);
    }
  }
  const { status, data } = await fetchJson(url, {
    headers: { Authorization: `Bearer ${token}` }, maxBytes: 512 * 1024, signal: AbortSignal.timeout(10000),
  });
  if (status < 200 || status >= 300) throw new Error(`Analytics returned HTTP ${status}`);
  if (data === null) throw new Error("Analytics returned an empty report");
  console.log(JSON.stringify(data, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
