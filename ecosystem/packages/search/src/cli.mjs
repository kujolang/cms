import { createSearchClient } from "./frontend.mjs";
import { fetchJson, origin } from "./http.mjs";

const [command, ...args] = process.argv.slice(2);
const help = "Usage: npm run --silent cli -- query <phrase> | status | refresh | metrics\n" +
  "Environment: SEARCH_URL (default http://127.0.0.1:4319); SEARCH_ADMIN_BEARER for operator commands.\n";

async function run() {
  if (!command || ["help", "--help"].includes(command)) return process.stdout.write(help);
  const url = origin(process.env.SEARCH_URL ?? "http://127.0.0.1:4319");
  if (command === "query") {
    const result = await createSearchClient(url)(args.join(" "));
    return process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  }
  const paths = { status: "/v1/index", refresh: "/v1/index/refresh", metrics: "/v1/metrics" };
  if (!Object.hasOwn(paths, command) || args.length) throw new Error(help);
  if (!process.env.SEARCH_ADMIN_BEARER) throw new Error("SEARCH_ADMIN_BEARER is required.");
  const reply = await fetchJson(url + paths[command], {
    method: command === "refresh" ? "POST" : "GET",
    signal: AbortSignal.timeout(10_000),
    headers: { authorization: "Bearer " + process.env.SEARCH_ADMIN_BEARER },
  });
  if (reply.status !== 200) throw new Error("Search operator API returned HTTP " + reply.status + ".");
  process.stdout.write(JSON.stringify(reply.data, null, 2) + "\n");
}

try {
  await run();
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
