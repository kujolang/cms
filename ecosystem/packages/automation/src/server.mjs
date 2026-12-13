import { open } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { cmsClient } from "./cms.mjs";
import { AutomationError, hash, json, previewEvent, readBytes, rules, runStates, secret, shape, uuid, verifiedEvent } from "./contracts.mjs";
import { dispatchRunner } from "./dispatch.mjs";
import { automationService } from "./service.mjs";
import { automationStore } from "./store.mjs";

function send(res, status, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": bytes.length,
    "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    ...(status === 401 && { "www-authenticate": "Bearer" }), ...(status === 413 && { connection: "close" }),
  }).end(bytes);
}
async function body(req, limit) {
  if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new AutomationError(415, "Send application/json.");
  if (Number(req.headers["content-length"]) > limit) throw new AutomationError(413, "Body exceeds its byte limit.");
  return readBytes(req.iterator({ destroyOnReturn: false }), limit);
}

export function createAutomationServer({
  cmsOrigin, cmsBearer, statusBearer, hookSecret, databasePath, ruleSource,
  dispatch, now = Date.now, fetchImpl = fetch, autoProcess = true,
}) {
  const keys = [cmsBearer, statusBearer, hookSecret];
  if (keys.some((key) => typeof key !== "string" || !secret.test(key)) || new Set(keys).size !== keys.length) {
    throw new Error("Configure distinct CMS, summary, and webhook credentials.");
  }
  const book = rules(ruleSource, typeof dispatch === "function");
  const cms = cmsClient({ origin: cmsOrigin, token: cmsBearer, fetchImpl });
  const store = automationStore(databasePath, now);
  const service = automationService({ rules: book, store, cms, dispatch, now });
  const statusKey = hash("Bearer " + statusBearer);

  async function handle(req, res) {
    const target = req.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\") || target.length > 1200) {
      throw new AutomationError(400, "Invalid request path.");
    }
    const { pathname, searchParams } = new URL(target, "http://127.0.0.1");
    const method = req.method;
    if (method === "GET" && pathname === "/health") {
      store.summary();
      return send(res, 200, { ready: true });
    }
    if (method === "POST" && pathname === "/webhooks/cms") {
      if (req.headers.origin) throw new AutomationError(401, "Use a trusted CMS webhook sender.");
      const event = verifiedEvent(await body(req, 16_384), req.headers, hookSecret, now());
      return send(res, 202, service.enqueue(event));
    }
    if (req.headers.origin) throw new AutomationError(401, "Use a trusted operator CLI or server.");
    const authorization = req.headers.authorization ?? "";
    if (method === "GET" && pathname === "/v1/status") {
      if (!timingSafeEqual(hash(authorization), statusKey)) throw new AutomationError(401, "The summary bearer is required.");
      return send(res, 200, store.summary());
    }
    if (!pathname.startsWith("/v1/admin/")) throw new AutomationError(404, "Unknown operation.");
    const session = /^Bearer (cms_session_[0-9a-f]{64})$/.exec(authorization)?.[1];
    if (!session) throw new AutomationError(401, "A CMS operator session is required.");
    const actor = await cms.operator(session);
    if (method === "GET" && pathname === "/v1/admin/rules") return send(res,200,{items:book});
    if (method === "POST" && pathname === "/v1/admin/rules/preview") {
      return send(res, 200, service.preview(previewEvent(json(await body(req, 1024)))));
    }
    if (method === "GET" && pathname === "/v1/admin/runs") {
      const rawOffset = searchParams.get("offset") ?? "0";
      const offset = Number(rawOffset);
      if (!/^\d{1,6}$/u.test(rawOffset) || offset > 100_000 || offset % 25) {
        throw new AutomationError(400, "Use an offset in multiples of 25.");
      }
      const state=searchParams.get("state"), rule=searchParams.get("rule");
      if ((state!==null && !runStates.includes(state)) || (rule!==null && !/^[a-z][a-z0-9_-]{0,63}$/u.test(rule)) ||
          new Set(searchParams.keys()).size !== searchParams.size ||
          [...searchParams.keys()].some(key => !["state", "rule", "offset"].includes(key))) throw new AutomationError(400,"Invalid run query.");
      return send(res,200,store.runPage(offset,state,rule));
    }
    if (method === "POST" && pathname === "/v1/admin/process") {
      shape(json(await body(req, 1024)), []);
      return send(res, 200, { processed: await service.tick() });
    }
    const path = /^\/v1\/admin\/runs\/([a-f0-9-]{36})(\/(?:decision|history))?$/.exec(pathname);
    if (path && uuid.test(path[1])) {
      if (!path[2] && method === "GET") return send(res, 200, service.read(path[1]));
      if (path[2]==="/history" && method==="GET") {
        const from=searchParams.get("after")??"0";
        if (searchParams.size>Number(searchParams.has("after")) || !/^(0|[1-9][0-9]{0,15})$/u.test(from) ||
            !Number.isSafeInteger(Number(from))) throw new AutomationError(400,"Invalid history checkpoint.");
        return send(res,200,store.historyPage(path[1],Number(from)));
      }
      if (path[2]==="/decision" && method === "POST") {
        const input = json(await body(req, 2048));
        shape(input, ["decision", "expected_version"]);
        if (!["approve", "reject"].includes(input.decision) || typeof input.expected_version !== "string" ||
            !input.expected_version.length || input.expected_version.length > 100) throw new AutomationError(400, "Send a decision and the reviewed version.");
        return send(res, 200, service.decide(path[1], input.decision, input.expected_version, actor));
      }
    }
    throw new AutomationError(404, "Unknown operation.");
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (req, res) => {
    void handle(req, res).catch((error) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      const known = error instanceof AutomationError;
      send(res, known ? error.status : 503, { error: known ? error.message : "Automation could not complete the operation." });
    });
  });
  server.maxConnections = 96;
  const interval = autoProcess ? setInterval(() => { void service.tick().catch(() => {}); }, 1000).unref() : null;
  let closing;
  return { server, close: () => closing ??= (async () => {
    if (interval) clearInterval(interval);
    await new Promise((done) => server.close(done));
    try { await service.drain(); } finally { store.close(); }
  })() };
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    return json(await readBytes(file.createReadStream({ autoClose: false }), limit));
  } finally { await file.close(); }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createAutomationServer({
    cmsOrigin: process.env.AUTOMATION_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    databasePath: process.env.AUTOMATION_DB_PATH ?? ".data/automation.sqlite",
    ruleSource: await loadConfiguration(process.env.AUTOMATION_RULES_PATH ?? "fixtures/rules.json"),
    cmsBearer: process.env.AUTOMATION_CMS_BEARER, statusBearer: process.env.AUTOMATION_STATUS_BEARER,
    hookSecret: process.env.AUTOMATION_HOOK_SECRET,
    dispatch: process.env.AUTOMATION_DISPATCH_ROOT ? dispatchRunner({
      root: process.env.AUTOMATION_DISPATCH_ROOT, output: process.env.AUTOMATION_DISPATCH_OUTPUT ?? ".data/dispatch",
      binary: process.env.KUJO_BIN,
    }) : undefined,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
  app.server.listen(Number(process.env.AUTOMATION_PORT ?? 4357), process.env.AUTOMATION_HOST ?? "127.0.0.1", () => {
    console.log("CMS Automation listening on port " + app.server.address().port);
  });
}
