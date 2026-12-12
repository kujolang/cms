import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { openWorkflow, WorkflowError } from "./workflow.mjs";
import { parseIsoInstant } from "./iso-instant.mjs";

const digest = (value) => createHash("sha256").update(value).digest();

function send(response, status, body) {
  const bytes = JSON.stringify(body);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(bytes), "x-content-type-options": "nosniff", ...(status === 413 ? { connection: "close" } : {}) });
  response.end(bytes);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new WorkflowError(415, "Expected application/json.");
  }
  const maxBody = 8192;
  if (Number(request.headers["content-length"]) > maxBody) throw new WorkflowError(413, "Request exceeds 8 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBody) throw new WorkflowError(413, "Request exceeds 8 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new WorkflowError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new WorkflowError(400, "Unknown workflow fields.");
  }
  return data;
}

function range(params) {
  const from = parseIsoInstant(params.get("from"), { allowDate: true });
  const until = parseIsoInstant(params.get("until"), { allowDate: true });
  if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 366 * 86_400_000) {
    throw new WorkflowError(400, "Supply from and until dates within one year.");
  }
  return [new Date(from).toISOString(), new Date(until).toISOString()];
}

function checkQuery(params, allowed) {
  const keys = [...params.keys()];
  if (keys.length !== new Set(keys).size || keys.some(name => !allowed.includes(name))) {
    throw new WorkflowError(400, "Use each supported workflow filter at most once.");
  }
}

function queryInteger(params, name, fallback) {
  const value = params.get(name);
  if (value === null) return fallback;
  if (!/^[1-9][0-9]{0,15}$/u.test(value)) throw new WorkflowError(400, "Invalid inbox page.");
  return Number(value);
}

export function createEditorialServer({ cmsOrigin, databasePath = ".data/editorial.sqlite", serviceBearer, now } = {}) {
  const base = origin(cmsOrigin);
  if (typeof serviceBearer !== "string" || serviceBearer.length < 32) throw new Error("Set EDITORIAL_SERVICE_BEARER to at least 32 characters.");
  const operator = digest("Bearer " + serviceBearer);

  async function cms(token, path, { method = "GET", body } = {}) {
    const headers = token ? { "x-cms-session": token } : {};
    if (body) headers["content-type"] = "application/json";
    const { status, data } = await fetchJson(base + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined, maxBytes: 2 * 1024 * 1024,
    });
    if (status < 200 || status >= 300) throw new WorkflowError(status, "CMS returned HTTP " + status + ".");
    if (data?.ok !== true || !data.data || typeof data.data !== "object" || Array.isArray(data.data)) {
      throw new WorkflowError(503, "CMS returned an invalid Editorial Workflow response.");
    }
    return data.data;
  }

  const workflow = openWorkflow({ databasePath, now, cms });
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) {
        return send(response, 400, { error: "Invalid request URL." });
      }
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const authorization = request.headers.authorization ?? "";
      if (method === "GET" && pathname === "/v1/status") {
        if (!request.headers.origin && timingSafeEqual(digest(authorization), operator)) return send(response, 200, workflow.stats());
        return send(response, 401, { error: "The connector bearer is required." });
      }
      const session = /^Bearer ([A-Za-z0-9._~-]{18,1024})$/u.exec(authorization)?.[1];
      if (!session || request.headers.origin) return send(response, 401, { error: "A CMS user session is required." });

      const identity = await cms(session, "/v1/auth/me");
      const actor = identity.user;
      if (identity.authenticated !== true || !Number.isSafeInteger(actor?.id) || actor.status !== "active") {
        return send(response, 401, { error: "An active CMS user is required." });
      }
      const catalog = await cms(null, "/v1/extensions/catalog");
      if (!catalog.plugins?.some((item) => item.status === "active" && item.manifest?.key === "editorial_workflow")) {
        return send(response, 404, { error: "Editorial Workflow is inactive." });
      }

      if (method === "POST" && pathname === "/v1/workflows") {
        return send(response, 201, await workflow.assign(actor, session, await read(request, ["entry_id", "assignee_id", "reviewer_id"])));
      }
      if (method === "GET" && pathname === "/v1/workflows") {
        checkQuery(searchParams, ["stage", "role"]);
        return send(response, 200, { assignments: workflow.list(actor, { stage: searchParams.get("stage"), role: searchParams.get("role") }) });
      }
      if (method === "GET" && pathname === "/v1/inbox") {
        checkQuery(searchParams, ["before", "limit"]);
        return send(response, 200, { events: workflow.inbox(actor, queryInteger(searchParams, "before", undefined), queryInteger(searchParams, "limit", undefined)) });
      }
      if (method === "GET" && pathname === "/v1/calendar") {
        checkQuery(searchParams, ["from", "until", "stage"]);
        return send(response, 200, { assignments: workflow.calendar(actor, ...range(searchParams), searchParams.get("stage")) });
      }
      const match = /^\/v1\/workflows\/([1-9][0-9]{0,14})(\/actions)?$/u.exec(pathname);
      if (match && method === "GET" && !match[2]) {
        checkQuery(searchParams, ["verify"]);
        if (searchParams.has("verify") && searchParams.get("verify") !== "current") throw new WorkflowError(400, "Use verify=current to verify a workflow.");
        const id = Number(match[1]);
        return send(response, 200, searchParams.get("verify") === "current" ?
          await workflow.getVerified(actor, session, id) : workflow.get(actor, id));
      }
      if (match && method === "POST" && match[2]) {
        const body = await read(request, ["action", "expected_version", "note", "at"]);
        return send(response, 200, await workflow.action(actor, session, Number(match[1]), body));
      }
      return send(response, 404, { error: "Unknown editorial operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof WorkflowError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Editorial Workflow could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => workflow.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createEditorialServer({ cmsOrigin: process.env.EDITORIAL_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    databasePath: process.env.EDITORIAL_DATABASE_PATH, serviceBearer: process.env.EDITORIAL_SERVICE_BEARER });
  const host = process.env.EDITORIAL_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.EDITORIAL_PORT ?? 4324), host,
    () => console.log("Editorial Workflow listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
