import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { allows, CrmError, openCrm, positive } from "./crm.mjs";
import { fetchJson, origin } from "./http.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 16 * 1024;
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new CrmError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new CrmError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new CrmError(413, "Request exceeds 16 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new CrmError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new CrmError(400, "Unsupported CRM fields.");
  }
  return data;
}

export function createCrmServer({
  cmsOrigin, databasePath = ".data/crm.sqlite", ingestSource = "lead_manager",
  statusBearer, ingestBearer, receiptSecret, now,
} = {}) {
  const base = origin(cmsOrigin);
  const credentials = [statusBearer, ingestBearer, receiptSecret];
  if (credentials.some((value) => typeof value !== "string" || value.length < 32) ||
      new Set(credentials).size !== credentials.length || !/^[a-z][a-z0-9_-]{0,63}$/u.test(ingestSource)) {
    throw new Error("Configure distinct CRM credentials and a stable integration source slug.");
  }
  const statusDigest = digest("Bearer " + statusBearer);
  const ingestDigest = digest("Bearer " + ingestBearer);
  const store = openCrm({ path: databasePath, receiptSecret, now });

  async function cms(path, session) {
    const { status, data } = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024,
      headers: session ? { "x-cms-session": session } : undefined });
    if (status !== 200 || data?.ok !== true) throw new CrmError(status === 200 ? 503 : status, "CMS access failed.");
    return data.data;
  }

  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((plugin) => plugin.status === "active" && plugin.manifest?.key === "crm")) {
      throw new CrmError(404, "CRM is inactive.");
    }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new CrmError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      if (request.headers.origin) throw new CrmError(401, "Use a trusted server or CLI.");
      const raw = request.headers.authorization ?? "";
      const supplied = digest(raw);
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(supplied, statusDigest)) throw new CrmError(401, "A connector bearer is required.");
        return send(response, 200, store.stats());
      }
      if (method === "POST" && pathname === "/v1/integrations/intake") {
        if (!timingSafeEqual(supplied, ingestDigest)) throw new CrmError(401, "An intake bearer is required.");
        await active();
        const intake = await read(request, ["event_id", "email", "name", "consent", "consent_version"]);
        return send(response, 200, store.capture({ ...intake, source: ingestSource }));
      }
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(raw)?.[1];
      if (!session) throw new CrmError(401, "A CMS user session is required.");
      const auth = await cms("/v1/auth/me", session);
      if (auth.authenticated !== true || !positive(auth.user?.id) || auth.user?.status !== "active") throw new CrmError(401, "The CMS identity is inactive.");
      const actor = auth.user;
      await active();
      if (method === "GET" && pathname === "/v1/contacts") {
        const single = [...searchParams.keys()].filter(key => key !== "tags");
        if (new Set(single).size !== single.length ||
            [...searchParams.keys()].some(key => !["tag", "tags", "offset", "organization", "name", "unassigned", "after", "limit", "summary"].includes(key))) {
          throw new CrmError(400, "Unknown or repeated query filter.");
        }
        const numeric = name => {
          const value = searchParams.get(name);
          if (value === null) return null;
          if (!/^\d{1,16}$/u.test(value)) throw new CrmError(400,"Invalid contact page filter.");
          return Number(value);
        };
        const flag = name => {
          const value = searchParams.get(name);
          if (value !== null && !["true","false"].includes(value)) throw new CrmError(400,"Invalid contact list flag.");
          return value === "true";
        };
        return send(response,200,store.contactsPage(actor,{ tag:searchParams.get("tag") ?? "",offset:numeric("offset") ?? 0,
          organization:numeric("organization"),name:searchParams.get("name") ?? "",unassigned:flag("unassigned"),
          allTags:searchParams.getAll("tags"), after:numeric("after"),limit:numeric("limit") ?? 100,summary:flag("summary") }));
      }
      if (method === "POST" && pathname === "/v1/contacts") return send(response, 201, store.create(actor,
        await read(request, ["email", "name", "organization_id", "tags"])));
      if (method === "GET" && pathname === "/v1/organizations") return send(response, 200, { organizations: store.organizations(actor) });
      if (method === "POST" && pathname === "/v1/organizations") return send(response, 201, store.createOrganization(actor,
        await read(request, ["name", "domain"])));
      if (method === "POST" && pathname === "/v1/retention") return send(response, 200, store.retention(actor,
        await read(request, ["days", "apply"])));
      const route = /^\/v1\/contacts\/([1-9][0-9]{0,14})(\/activity)?$/u.exec(pathname);
      if (route && method === "GET" && !route[2]) return send(response, 200, store.get(actor, Number(route[1])));
      if (route && method === "POST" && route[2]) return send(response, 201, store.record(actor, Number(route[1]),
        await read(request, ["expected_version", "kind", "details"])));
      if (route && method === "PATCH" && !route[2]) {
        const input = await read(request, ["expected_version", "name", "owner_id", "organization_id", "tags"]);
        if (input.owner_id !== undefined && input.owner_id !== null) {
          if (!allows(actor, "crm.manage") || !positive(input.owner_id)) throw new CrmError(403, "A CRM manager must select a valid owner.");
          const owner = await cms("/v1/users/" + input.owner_id, session);
          if (owner.status !== "active") throw new CrmError(400, "The new CRM owner must be an active CMS user.");
        }
        return send(response, 200, store.update(actor, Number(route[1]), input));
      }
      return send(response, 404, { error: "Unknown CRM operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof CrmError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "CRM could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createCrmServer({ cmsOrigin: process.env.CRM_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    databasePath: process.env.CRM_DATABASE_PATH, ingestSource: process.env.CRM_INGEST_SOURCE,
    statusBearer: process.env.CRM_STATUS_BEARER, ingestBearer: process.env.CRM_INGEST_BEARER,
    receiptSecret: process.env.CRM_RECEIPT_SECRET });
  const host = process.env.CRM_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.CRM_PORT ?? 4326), host, () => console.log("CRM listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
