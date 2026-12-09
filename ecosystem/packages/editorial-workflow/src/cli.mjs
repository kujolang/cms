import { fetchJson, origin } from "./http.mjs";

const [command, first, second, third, fourth, fifth] = process.argv.slice(2);
const usage = `Usage: npm run --silent cli -- <command>
  list | get <entry-id> | inbox | calendar <from> <until>
  assign <entry-id> <assignee-id> <reviewer-id>
  action <entry-id> <expected-version> <command> [schedule-at] [note]
  status
Set EDITORIAL_URL (default loopback port 4324) and a CMS_SESSION_TOKEN. Status uses EDITORIAL_SERVICE_BEARER.`;
const actions = ["request_review", "request_changes", "approve", "schedule", "publish", "retry", "reset", "sync"];
const id = (value) => {
  if (!/^[1-9][0-9]{0,14}$/u.test(value ?? "")) throw new Error("Expected a positive numeric ID or version.");
  return Number(value);
};

async function run() {
  if (!command || command === "--help") return process.stdout.write(usage + "\n");
  const base = origin(process.env.EDITORIAL_URL ?? "http://127.0.0.1:4324");
  const bearer = command === "status" ? process.env.EDITORIAL_SERVICE_BEARER : process.env.CMS_SESSION_TOKEN;
  if (!bearer) throw new Error("An appropriate session or service bearer is required.");
  let path;
  let body;
  switch (command) {
    case "list": path = "/v1/workflows"; break;
    case "get": path = "/v1/workflows/" + id(first); break;
    case "inbox": path = "/v1/inbox"; break;
    case "status": path = "/v1/status"; break;
    case "calendar": path = "/v1/calendar?" + new URLSearchParams({ from: first, until: second }); break;
    case "assign":
      path = "/v1/workflows"; body = { entry_id: id(first), assignee_id: id(second), reviewer_id: id(third) }; break;
    case "action":
      if (!actions.includes(third)) throw new Error("Unknown editorial action.");
      path = "/v1/workflows/" + id(first) + "/actions";
      body = { action: third, expected_version: id(second), ...(third === "schedule" ? { at: fourth, note: fifth } : { note: fourth }) };
      break;
    default: throw new Error(usage);
  }
  const headers = { authorization: "Bearer " + bearer, ...(body ? { "content-type": "application/json" } : {}) };
  const reply = await fetchJson(base + path, { method: body ? "POST" : "GET", headers,
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000), maxBytes: 512 * 1024 });
  if (reply.status < 200 || reply.status >= 300) throw new Error("Workflow returned HTTP " + reply.status + ".");
  process.stdout.write(JSON.stringify(reply.data, null, 2) + "\n");
}

try { await run(); }
catch (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }
