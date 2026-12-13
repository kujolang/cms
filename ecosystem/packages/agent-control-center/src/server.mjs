import { open } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { automationSummary, baseOrigin, ControlError, hash, json, readBytes, registry, scopeKey, secret, shape } from "./contracts.mjs";
import { gateway } from "./cms.mjs";
import { evidenceReader } from "./evidence.mjs";

const searchKey = value => value.normalize("NFC").toLowerCase().normalize("NFC");

const page = readFileSync(new URL("./index.html", import.meta.url));
const browser = readFileSync(new URL("./browser.mjs", import.meta.url));
const stylesheet = readFileSync(new URL("./styles.css", import.meta.url));
const safeType = "application/json; charset=utf-8";

function send(response, status, value, contentType = safeType) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  response.writeHead(status, { "content-type": contentType, "content-length": bytes.length, "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...(status === 401 && { "www-authenticate": "Bearer" }), ...(status === 413 && { connection: "close" }),
  }).end(bytes);
}

async function body(request) {
  if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new ControlError(415, "Send application/json.");
  if (Number(request.headers["content-length"]) > 2048) throw new ControlError(413, "Request exceeds its byte limit.");
  return json(await readBytes(request.iterator({ destroyOnReturn: false }), 2048));
}

function assignmentView(item) {
  return { key: item.key, label: item.label, agent: item.agent, entry_id: item.entry_id,
    evidence_count: item.dispatch.length + item.runledger.length };
}
function paramsOnly(params, names) {
  if (new Set(params.keys()).size!==params.size || [...params.keys()].some(name=>!names.includes(name))) {
    throw new ControlError(400,"Invalid or duplicate filters.");
  }
}
function queryNumber(value,min,max) {
  if (!/^(0|[1-9][0-9]{0,15})$/u.test(value) || !Number.isSafeInteger(Number(value)) || Number(value)<min || Number(value)>max) {
    throw new ControlError(400,"A numeric filter is outside its supported range.");
  }
  return Number(value);
}
export function createAgentControlServer({
  cmsOrigin, siteUrl, statusBearer, registrySource, dispatchRoot, runledgerRoot, cmsFetch = fetch, now=Date.now,
}) {
  if (typeof statusBearer !== "string" || !secret.test(statusBearer)) throw new Error("Use a dedicated status credential.");
  const books = registry(registrySource);
  const origin = baseOrigin(siteUrl);
  const cms = gateway({ cmsOrigin, fetchImpl: cmsFetch });
  const statusKey = hash("Bearer " + statusBearer);
  const evidence = evidenceReader({ dispatchRoot, runledgerRoot });
  const summary = { agents: books.agents.size, assignments: books.assignments.size,
    evidence_references: [...books.assignments.values()].reduce((count, item) => count + item.dispatch.length + item.runledger.length, 0) };

  async function handle(request, response) {
    const target = request.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\") || target.length > 1024) {
      throw new ControlError(400, "Invalid request path.");
    }
    const { pathname, searchParams } = new URL(target, origin);
    const { method } = request;
    if (method === "GET") {
      if (pathname === "/" || pathname === "/control") return send(response, 200, page, "text/html; charset=utf-8");
      if (pathname === "/assets/control.mjs") return send(response, 200, browser, "text/javascript; charset=utf-8");
      if (pathname === "/assets/control.css") return send(response, 200, stylesheet, "text/css; charset=utf-8");
      if (pathname === "/health") return send(response, 200, { ready: true });
      if (pathname === "/v1/status") {
        if (request.headers.origin || !timingSafeEqual(hash(request.headers.authorization ?? ""), statusKey)) {
          throw new ControlError(401, "The private summary bearer is required.");
        }
        return send(response, 200, summary);
      }
    }
    if (!pathname.startsWith("/v1/admin/")) throw new ControlError(404, "Unknown operation.");
    if (request.headers.origin && request.headers.origin !== origin) throw new ControlError(403, "Origin is not allowed.");
    const session = /^Bearer (cms_session_[a-f0-9]{64})$/.exec(request.headers.authorization ?? "")?.[1];
    if (!session) throw new ControlError(401, "A current CMS operator session is required.");
    const actor = await cms.operator(session);
    await cms.requireActive();
    if (method === "GET" && pathname === "/v1/admin/assignments") {
      paramsOnly(searchParams,["agent","entry_id","q"]);
      const agent=searchParams.get("agent"), query=searchKey(searchParams.get("q")?.trim() ?? "");
      if ((agent!==null && !scopeKey.test(agent)) || query?.length>90) throw new ControlError(400,"Invalid assignment filters.");
      const entry = searchParams.has("entry_id") ? queryNumber(searchParams.get("entry_id"),1,Number.MAX_SAFE_INTEGER) : null;
      const visible = [...books.assignments.values()].filter(item=>item.operators.includes(actor.id) &&
        (agent===null || item.agent===agent) && (entry===null || item.entry_id===entry) &&
        (!query || searchKey(item.label).includes(query)));
      const agents = [...new Set(visible.map((item) => item.agent))].map((key) => {
        const listed = books.agents.get(key);
        return { key, name: listed.name, runtime: listed.runtime };
      });
      return send(response, 200, { agents, assignments: visible.map(assignmentView), may_approve: actor.may_approve });
    }
    const route = /^\/v1\/admin\/assignments\/([a-z0-9_-]+)(?:\/(evidence|approvals|automation|readiness))?$/.exec(pathname);
    if (!route || !scopeKey.test(route[1])) throw new ControlError(404, "Unknown operation.");
    const approval = books.assignments.get(route[1]);
    if (!approval || !approval.operators.includes(actor.id)) throw new ControlError(404, "Assignment not found.");
    if (method === "GET" && !route[2]) {
      const capabilities = await Promise.all(approval.capabilities.map((name) => cms.capability(name, session)));
      return send(response, 200, { ...assignmentView(approval), capabilities, approvals: [...approval.approvals.values()],
        may_approve: actor.may_approve });
    }
    if (method === "GET" && route[2] === "evidence") {
      paramsOnly(searchParams,["source","offset","limit"]);
      const source=searchParams.get("source");
      if (source!==null && !["dispatch","runledger"].includes(source)) throw new ControlError(400,"Invalid evidence source.");
      const offset=queryNumber(searchParams.get("offset")??"0",0,20),limit=queryNumber(searchParams.get("limit")??"20",1,20);
      const total=(source==="runledger"?0:approval.dispatch.length)+(source==="dispatch"?0:approval.runledger.length);
      const items=await evidence(approval,{source,offset,limit});
      return send(response,200,{items,...(searchParams.size && {total,next_offset:offset+limit<total?offset+limit:null})});
    }
    if (method === "GET" && route[2] === "readiness") {
      paramsOnly(searchParams,["max_age_hours"]);
      const maximum=searchParams.has("max_age_hours")?queryNumber(searchParams.get("max_age_hours"),1,8760):null;
      const [capabilities, records] = await Promise.all([
        Promise.all(approval.capabilities.map(name => cms.capability(name, session))), evidence(approval),
      ]);
      const disabled = capabilities.filter(item => !item.enabled && item.status !== "unavailable").map(item => item.name);
      const unavailable = capabilities.filter(item => item.status === "unavailable").map(item => item.name);
      const freshness={ fresh:0, stale:0, unknown:0 };
      if (maximum!==null) {
        const time=now();
        for (const item of records) {
          const updated=/(?:Z|[+-]\d\d:\d\d)$/u.test(item.updated_at??"") ? Date.parse(item.updated_at) : NaN;
          freshness[!Number.isFinite(updated)||updated>time?"unknown":time-updated>maximum*3600000?"stale":"fresh"]++;
        }
      }
      const eligible = [...approval.approvals.values()].filter(link=>actor.may_approve &&
        capabilities.some(item=>item.name===link.ability && item.enabled && item.requires_approval)).map(link=>link.ability);
      return send(response, 200, { key: approval.key, capabilities: { enabled: capabilities.length - disabled.length - unavailable.length, disabled, unavailable },
        evidence: { configured: records.length, readable: records.filter(item => item.status !== "unavailable").length },
        linked_approvals: approval.approvals.size, may_approve: actor.may_approve,
        eligible_approval_abilities:[...new Set(eligible)], ...(maximum!==null && { freshness:{max_age_hours:maximum,...freshness} }) });
    }
    if (method === "GET" && route[2] === "automation" && approval.capabilities.includes(automationSummary)) {
      return send(response, 200, await cms.automation(session));
    }
    if (method === "POST" && route[2] === "approvals") {
      if (!actor.may_approve) throw new ControlError(403, "CMS administrator approval permission required.");
      const value = await body(request);
      shape(value, ["invocation_id", "decision"]);
      if (value.decision !== "approve" || typeof value.invocation_id !== "string") {
        throw new ControlError(400, "Send an explicit approval decision and linked invocation.");
      }
      const link = approval.approvals.get(value.invocation_id);
      if (!link) throw new ControlError(404, "Approval reference not found in this assignment.");
      return send(response, 201, await cms.approve(link, session));
    }
    throw new ControlError(404, "Unknown operation.");
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
    void handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      const known = error instanceof ControlError;
      send(response, known ? error.status : 503, { error: known ? error.message : "The control center request failed." });
    });
  });
  server.maxConnections = 64;
  return server;
}

async function loadConfiguration(path) {
  const limit = 4 * 1024 * 1024;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Configuration must be a regular file.");
    if (info.size > limit) throw new Error("Configuration exceeds 4 MiB.");
    const chunks = [];
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length;
      if (size > limit) throw new Error("Configuration exceeds 4 MiB.");
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await file.close(); }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const server = createAgentControlServer({
    siteUrl: process.env.AGENT_CONTROL_SITE_URL ?? "http://127.0.0.1:4358",
    cmsOrigin: process.env.AGENT_CONTROL_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    statusBearer: process.env.AGENT_CONTROL_STATUS_BEARER,
    registrySource: await loadConfiguration(process.env.AGENT_CONTROL_REGISTRY ?? "fixtures/registry.json"),
    dispatchRoot: process.env.AGENT_CONTROL_DISPATCH_ROOT, runledgerRoot: process.env.AGENT_CONTROL_RUNLEDGER_ROOT,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
  server.listen(Number(process.env.AGENT_CONTROL_PORT ?? 4358), process.env.AGENT_CONTROL_HOST ?? "127.0.0.1", () => {
    console.log("Agent Control Center listening on port " + server.address().port);
  });
}
