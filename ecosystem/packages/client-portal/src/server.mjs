import { createServer } from "node:http";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cleanText, readConfig, requiredFields, userId, uuidPattern } from "./model.mjs";
import { createJournal } from "./store.mjs";
import { loadFile, privateRoot } from "./files.mjs";

const maxPayload = 8 * 1024;
const maxCmsResponse = 4 * 1024 * 1024;
const pathPattern = /^\/v1\/projects(?:\/([a-z0-9][a-z0-9-]{1,63})(?:\/(updates|messages|files|activity|activity-summary)(?:\/([a-z0-9][a-z0-9-]{1,63}))?)?)?$/u;

class PortalError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function baseOrigin(value) {
  const parsed = new URL(value);
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error("Configure a bare CMS HTTP(S) origin");
  return parsed.origin;
}
function send(req, res, status, value, headers = {}) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Authorization",
    ...headers,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}
async function readBody(stream, max) {
  let length = 0;
  const buffers = [];
  for await (const chunk of (stream.iterator?.({ destroyOnReturn: false }) || stream)) {
    length += chunk.byteLength;
    if (length > max) throw new PortalError(413, "Request or upstream response exceeded its size limit");
    buffers.push(Buffer.from(chunk));
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(buffers)));
}
function record(project, user) {
  return { id: project.id, account: { id: project.account.id, name: project.account.name },
    title: project.title, description: project.description, role: project.grants.get(user) };
}
function cursor(parameters) {
  if ([...parameters.keys()].some((name) => name !== "before") || parameters.getAll("before").length > 1) {
    throw new PortalError(400, "Invalid paging");
  }
  if (!parameters.has("before")) return Number.MAX_SAFE_INTEGER;
  const raw = parameters.get("before");
  if (!/^[1-9]\d{0,15}$/u.test(raw) || !Number.isSafeInteger(Number(raw))) throw new PortalError(400, "Invalid paging");
  return Number(raw);
}
function activityQuery(parameters) {
  const options = ["after", "before", "kind", "role", "limit"];
  if ([...parameters.keys()].some(name => !options.includes(name)) || new Set(parameters.keys()).size !== parameters.size ||
      (parameters.has("before") && parameters.has("after"))) throw new PortalError(400, "Invalid activity filters or cursor");
  const kind = parameters.get("kind");
  const role = parameters.get("role");
  const limit = parameters.get("limit") ?? "25";
  const after = parameters.get("after");
  if ((kind !== null && !["update", "message"].includes(kind)) || (role !== null && !["client", "staff"].includes(role)) ||
      !/^(?:[1-9]|[1-4][0-9]|50)$/u.test(limit) ||
      (after !== null && (!/^(0|[1-9][0-9]{0,15})$/u.test(after) || !Number.isSafeInteger(Number(after))))) {
    throw new PortalError(400, "Invalid activity filters or cursor");
  }
  const before = new URLSearchParams();
  if (parameters.has("before")) before.set("before", parameters.get("before"));
  return { before: cursor(before), after: after === null ? null : Number(after), kind, role, limit: Number(limit) };
}
async function submission(request, kind) {
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers["content-type"] || "")) throw new PortalError(415, "Use application/json");
  if (Number(request.headers["content-length"]) > maxPayload) throw new PortalError(413, "Request exceeds 8 KiB");
  let body;
  try { body = await readBody(request, maxPayload); }
  catch (error) {
    if (error instanceof PortalError) throw error;
    throw new PortalError(400, "Invalid JSON");
  }
  const update = kind === "update";
  if (!requiredFields(body, update ? ["request_id", "title", "body"] : ["request_id", "body"]) ||
      typeof body.request_id !== "string" || !uuidPattern.test(body.request_id) || !cleanText(body.body, 2000) ||
      (update && !cleanText(body.title, 100))) throw new PortalError(400, "Invalid submission");
  return { request_id: body.request_id, title: update ? body.title.trim() : "", body: body.body.trim() };
}

export async function createClientPortal({
  cmsOrigin, config, filesDirectory, database = ":memory:", fetcher = fetch, now = Date.now,
} = {}) {
  const cms = baseOrigin(cmsOrigin);
  const projects = readConfig(config);
  const hasFiles = [...projects.values()].some((project) => project.files.size > 0);
  const privateFiles = hasFiles ? await privateRoot(filesDirectory) : null;
  const journal = createJournal(database);

  async function cmsRequest(path, token) {
    try {
      const headers = { Accept: "application/json" };
      if (token) headers["x-cms-session"] = token;
      const upstream = await fetcher(cms + path, {
        headers, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4500),
      });
      if (!upstream.ok || !upstream.body) {
        void upstream.body?.cancel().catch(() => {});
        if (token && [401,403].includes(upstream.status)) throw new PortalError(401, "Sign in to access the portal");
        throw new Error("CMS is unavailable");
      }
      const { ok, data } = await readBody(upstream.body, maxCmsResponse);
      if (ok !== true || !data) throw new Error("CMS response could not be verified");
      return data;
    } catch (error) {
      if (error instanceof PortalError && error.status === 401) throw error;
      throw new PortalError(503, "The portal is temporarily unavailable");
    }
  }
  async function identity(request) {
    const token = /^Bearer ([A-Za-z0-9._~-]{16,2048})$/i.exec(request.headers.authorization || "")?.[1];
    if (!token) throw new PortalError(401, "Sign in to access the portal");
    const catalog = await cmsRequest("/v1/extensions/catalog");
    if (!Array.isArray(catalog.plugins)) throw new PortalError(503, "The portal is temporarily unavailable");
    if (!catalog.plugins.some((item) => item?.status === "active" && item.manifest?.key === "client-portal")) {
      throw new PortalError(404, "Not found");
    }
    const data = await cmsRequest("/v1/auth/me", token);
    if (data.authenticated !== true || data.user?.status !== "active" || !userId(data.user.id)) {
      throw new PortalError(401, "Sign in to access the portal");
    }
    return data.user.id;
  }

  const server = createServer({ requestTimeout: 12000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req,res) => {
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//")) throw new PortalError(404, "Not found");
      const url = new URL(req.url, "http://portal.local");
      const match = pathPattern.exec(url.pathname);
      if (!match) throw new PortalError(404, "Not found");
      const [, id, section, key] = match;
      if ((section === "files") !== Boolean(key)) throw new PortalError(404, "Not found");
      const method = req.method;
      const writing = method === "POST";
      const head = method === "HEAD";
      const canPost = section === "messages" || section === "updates";
      if (method !== "GET" && !head && !(writing && canPost)) return send(req,res,405,{ error: "Method not allowed" },{ Allow: canPost ? "GET, HEAD, POST" : "GET, HEAD" });

      const user = await identity(req);
      if (!id) {
        const allowed = [...projects.values()].filter((project) => project.grants.has(user));
        return send(req,res,200,{ items: allowed.map((project) => record(project,user)) });
      }
      const project = projects.get(id);
      const role = project?.grants.get(user);
      if (!role) throw new PortalError(404, "Not found");
      if (!section) {
        const files = [...project.files.values()].map(({key,label,bytes}) => ({key,label,bytes}));
        return send(req,res,200,{ ...record(project,user), files });
      }
      if (section === "activity") return send(req,res,200,journal.activity(project,activityQuery(url.searchParams)));
      if (section === "activity-summary") return send(req,res,200,journal.activitySummary(project));
      if (section === "files") {
        const resource = project.files.get(key);
        if (!resource) throw new PortalError(404, "Not found");
        let contents;
        try { contents = await loadFile(privateFiles, resource); }
        catch { throw new PortalError(404, "Not found"); }
        return send(req,res,200,contents,{
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="' + resource.filename + '"',
        });
      }
      const kind = section === "updates" ? "update" : "message";
      if (!writing) return send(req,res,200,journal.list(project,kind,cursor(url.searchParams)));
      if (kind === "update" && role !== "staff") throw new PortalError(403, "Only project staff may post updates");
      const input = await submission(req,kind);
      const post = journal.put(project,kind,user,role,input,now());
      if (post.conflict) throw new PortalError(409, "The request ID already belongs to another submission");
      return send(req,res,post.created ? 201 : 200,post.result);
    } catch (error) {
      const authorized = error instanceof PortalError;
      return send(req,res,authorized ? error.status : 500,{ error: authorized ? error.message : "The portal is temporarily unavailable" },error.status === 413 ? { Connection: "close" } : {});
    }
  });
  server.on("close", () => journal.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const path = process.env.PORTAL_CONFIG;
  const database = process.env.PORTAL_DATABASE;
  const port = Number(process.env.PORTAL_PORT || 4346);
  if (!path || !database || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Configure PORTAL_CONFIG, PORTAL_DATABASE and a valid PORTAL_PORT");
  const configFile = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let config;
  try {
    if (!(await configFile.stat()).isFile()) throw new Error("Portal configuration must be a regular file");
    config = await readBody(configFile.createReadStream({ autoClose: false }), 256 * 1024);
  } finally { await configFile.close(); }
  process.umask(0o077);
  const server = await createClientPortal({ cmsOrigin: process.env.CMS_ORIGIN, config, filesDirectory: process.env.PORTAL_FILES, database });
  server.listen(port, process.env.PORTAL_HOST || "127.0.0.1", () => console.log("Client Portal listening on port " + port));
}
