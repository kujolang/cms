import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { CommentError, commentsSection, hasPermission, identifier, openComments } from "./comments.mjs";
import { fetchJson, origin } from "./http.mjs";

const entryRoute = /^\/v1\/comments\/([a-z][a-z0-9_-]{1,63})\/([a-z0-9][a-z0-9_-]{1,63})(\/html)?$/u;
const states = ["pending", "approved", "hidden"];

async function payload(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new CommentError(415, "Expected application/json");
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) throw new CommentError(413, "Comment request is too large");
    chunks.push(chunk);
  }
  let result;
  try { result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new CommentError(400, "Invalid comment JSON"); }
  if (!result || Array.isArray(result) || typeof result !== "object" || Object.keys(result).some(name => !fields.includes(name))) {
    throw new CommentError(400, "Invalid comment fields");
  }
  return result;
}

function send(response, status, result, html = false) {
  return response.writeHead(status, {
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
  }).end(html ? result : JSON.stringify(result));
}

export function createCommentsServer({ cmsOrigin, databasePath, participation = "signed_in", now }) {
  const base = origin(cmsOrigin);
  if (!["signed_in", "closed"].includes(participation) && !/^comments\.[a-z][a-z0-9_-]{1,30}$/u.test(participation)) {
    throw new Error("Invalid comment participation rule");
  }
  const store = openComments(databasePath, now);
  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 2 * 1024 * 1024, headers: session ? { "x-cms-session": session } : undefined });
    if ([401, 403, 404].includes(reply.status)) throw new CommentError(reply.status, "CMS entry or session is unavailable");
    if (reply.status !== 200 || reply.data?.ok !== true) throw new CommentError(503, "CMS is temporarily unavailable");
    return reply.data.data;
  }
  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some(x => x.status === "active" && x.manifest?.key === "comments")) throw new CommentError(404, "Comments are inactive");
  }

  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1000) throw new CommentError(400, "Invalid comment route");
      const { pathname, searchParams } = new URL(request.url, base);
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      await active();
      const entryMatch = entryRoute.exec(pathname);
      if (entryMatch && (method === "GET" || (method === "POST" && !entryMatch[3]))) {
        const entry = await cms("/v1/entries/by-slug/" + entryMatch[1] + "/" + entryMatch[2]);
        if (!Number.isSafeInteger(entry.id) || entry.status !== "published") throw new CommentError(404, "Entry is unavailable");
        if (method === "GET") {
          const page = store.publicPage(entry.id);
          return send(response, 200, entryMatch[3] ? commentsSection(page.comments, page) : page, !!entryMatch[3]);
        }
        const actor = await member(request);
        if (participation === "closed" || (participation !== "signed_in" && !hasPermission(actor, participation))) {
          throw new CommentError(403, "Comment participation is restricted");
        }
        const data = await payload(request, ["request_id", "parent", "body", "website"]);
        if (typeof data.request_id !== "string" || !identifier.test(data.request_id) ||
            (data.parent != null && (typeof data.parent !== "string" || !identifier.test(data.parent))) ||
            (data.website != null && data.website !== "") || typeof data.body !== "string" ||
            !data.body.trim() || data.body.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(data.body)) {
          throw new CommentError(400, "Invalid comment submission");
        }
        const result = store.submit(entry.id, actor, { ...data, body: data.body.trim() });
        return send(response, result.reused ? 200 : 202, result);
      }
      const decision = /^\/v1\/moderation\/([^/]+)$/u.exec(pathname);
      if ((method === "GET" && pathname === "/v1/moderation") || (method === "POST" && decision && identifier.test(decision[1]))) {
        const actor = await member(request);
        if (!hasPermission(actor, "comments.moderate")) throw new CommentError(403, "Comment moderator permission is required");
        if (decision) {
          const body = await payload(request, ["state", "version"]);
          if (!["approved", "hidden"].includes(body.state) || !Number.isSafeInteger(body.version) || body.version < 1) {
            throw new CommentError(400, "Invalid moderation decision");
          }
          return send(response, 200, store.decide(decision[1], body.state, body.version, actor.id));
        }
        const names = [...searchParams.keys()];
        if (names.length !== new Set(names).size || names.some(name => !["state", "offset", "entry", "before", "limit", "summary", "ancestry"].includes(name))) {
          throw new CommentError(400, "Use each supported moderation filter at most once");
        }
        const state = searchParams.get("state") ?? "pending";
        const offset = searchParams.get("offset") ?? "0";
        if (!states.includes(state) || !/^\d{1,4}$/u.test(offset)) throw new CommentError(400, "Invalid moderation query");
        const number=name=>{
          const value=searchParams.get(name);
          if (value===null) return null;
          if (!/^\d{1,16}$/u.test(value)) throw new CommentError(400,"Invalid moderation numeric filter");
          return Number(value);
        };
        const flag=name=>{
          const value=searchParams.get(name);
          if (value!==null && !["true","false"].includes(value)) throw new CommentError(400,"Invalid moderation flag");
          return value==="true";
        };
        return send(response,200,store.moderationPage(state,Number(offset),{
          entry:number("entry"),before:number("before"),limit:number("limit")??50,summary:flag("summary"),ancestry:flag("ancestry"),
        }));
      }
      return send(response, 404, { error: "Unknown comment operation" });
    } catch (error) {
      return send(response, error instanceof CommentError ? error.status : 503,
        { error: error instanceof CommentError ? error.message : "Comments are temporarily unavailable" });
    }
  });
  async function member(request) {
    const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(request.headers.authorization ?? "")?.[1];
    if (request.headers.origin || !token) throw new CommentError(401, "Use a trusted server with a CMS session");
    const identity = await cms("/v1/auth/me", token);
    if (!identity.authenticated || !Number.isSafeInteger(identity.user?.id) || identity.user.status !== "active") {
      throw new CommentError(401, "CMS session is inactive");
    }
    return identity.user;
  }
  server.on("close", store.close);
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.COMMENTS_PORT ?? 4328);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid COMMENTS_PORT");
  createCommentsServer({ cmsOrigin: process.env.CMS_ORIGIN, databasePath: process.env.COMMENTS_DB ?? "./private/comments.sqlite",
    participation: process.env.COMMENTS_PARTICIPATION }).listen(port, "127.0.0.1");
}
