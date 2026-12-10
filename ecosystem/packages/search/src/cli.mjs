import { createSearchClient } from "./frontend.mjs";
import { fetchJson, origin } from "./http.mjs";
import { readPreviewBody } from "./preview.mjs";

const [command, ...args] = process.argv.slice(2);
const help = "Usage: npm run --silent cli -- query <phrase> | status | refresh | metrics | preview < synthetic.json\n" +
  "Environment: SEARCH_URL (default http://127.0.0.1:4319); SEARCH_ADMIN_BEARER for operator commands.\n";

async function run() {
  if (!command || ["help", "--help"].includes(command)) return process.stdout.write(help);
  const url = origin(process.env.SEARCH_URL ?? "http://127.0.0.1:4319");
  if (command === "query") {
    const result = await createSearchClient(url)(args.join(" "));
    return process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  }
  const paths = { status: "/v1/index", refresh: "/v1/index/refresh", metrics: "/v1/metrics", preview: "/v1/index/preview" };
  if (!Object.hasOwn(paths, command) || args.length) throw new Error(help);
  if (!process.env.SEARCH_ADMIN_BEARER) throw new Error("SEARCH_ADMIN_BEARER is required.");
  const headers = { authorization: "Bearer " + process.env.SEARCH_ADMIN_BEARER };
  let body;
  if (command === "preview") {
    if (process.stdin.isTTY) throw new Error("Provide the synthetic preview JSON on standard input.");
    body = await readPreviewBody(process.stdin);
    if (!body) throw new Error("The synthetic preview body exceeds 2 KiB.");
    headers["content-type"] = "application/json";
  }
  const reply = await fetchJson(url + paths[command], {
    method: command === "refresh" || command === "preview" ? "POST" : "GET",
    signal: AbortSignal.timeout(10_000),
    headers, body,
  });
  if (reply.status !== 200) throw new Error("Search operator API returned HTTP " + reply.status + ".");
  process.stdout.write(JSON.stringify(reply.data, null, 2) + "\n");
  if (command === "preview" && reply.data.expectation_met === false) process.exitCode = 1;
}

try {
  await run();
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
