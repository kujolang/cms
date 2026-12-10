import { fetchJson } from "./http.mjs";

const [command, value] = process.argv.slice(2);
try {
  if (command !== "report" || !value) throw new Error("Usage: npm run cli -- report ANALYTICS_ORIGIN");
  const origin = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname);
  if (!(origin.protocol === "https:" || origin.protocol === "http:" && loopback) ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Invalid analytics reporting origin");
  const token = process.env.ANALYTICS_ADMIN_BEARER;
  if (!token) throw new Error("ANALYTICS_ADMIN_BEARER is required");
  const { status, data } = await fetchJson(origin.origin + "/v1/report", {
    headers: { Authorization: `Bearer ${token}` }, maxBytes: 512 * 1024, signal: AbortSignal.timeout(10000),
  });
  if (status < 200 || status >= 300) throw new Error(`Analytics returned HTTP ${status}`);
  if (data === null) throw new Error("Analytics returned an empty report");
  console.log(JSON.stringify(data, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
