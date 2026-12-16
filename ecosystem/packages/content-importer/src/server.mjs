import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { ImportError, workflow } from "./import.mjs";

function send(response, status, value) {
  return response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff", ...(status === 413 && { Connection: "close" }) }).end(JSON.stringify(value));
}
async function payload(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new ImportError(415, "Expected application/json");
  if (Number(request.headers["content-length"]) > 1024 * 1024) throw new ImportError(413, "Draft import payload is too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new ImportError(413, "Draft import payload is too large");
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ImportError(400, "Invalid draft import body"); }
}

export function createContentImporter({ cmsOrigin }) {
  const base = origin(cmsOrigin);
  let applying = false;
  return createServer({ requestTimeout: 20000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      if (method !== "POST" || !["/v1/preview", "/v1/apply", "/v1/progress"].includes(url)) return send(response, 404, { error: "Unknown import operation" });
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
      if (headers.origin || !token) throw new ImportError(401, "A trusted CMS import session is required");
      const signal = AbortSignal.timeout(25000);
      async function cms(path, body, { replay, missing } = {}) {
        const reply = await fetchJson(base + path, {
          maxBytes: 2 * 1024 * 1024, method: body ? "POST" : "GET", body: body && JSON.stringify(body), signal,
          headers: { "x-cms-session": token, ...(body && { "Content-Type": "application/json" }), ...(replay && { "Idempotency-Key": replay }) },
        });
        if (missing && reply.status === 404) return null;
        if (reply.status >= 400 && reply.status < 500) throw new ImportError(reply.status, "CMS could not allow the import operation");
        if (reply.status >= 500 || reply.data?.ok !== true) throw new ImportError(503, "CMS import is temporarily unavailable");
        return reply.data.data;
      }
      const identity = await cms("/v1/auth/me");
      const actor = identity.user;
      if (!identity.authenticated || actor?.status !== "active" ||
          !actor.permissions?.some(permission => ["*", "content_import.*", "content_import.write"].includes(permission))) {
        throw new ImportError(403, "Draft import permission is required");
      }
      const active = await cms("/v1/extensions/catalog");
      if (!active.plugins?.some(item => item.status === "active" && item.manifest?.key === "content_importer")) {
        throw new ImportError(404, "Content Importer is inactive");
      }
      const input = await payload(request);
      const importer = workflow(cms);
      if (url === "/v1/preview") return send(response, 200, await importer.preview(input));
      if (url === "/v1/progress") return send(response, 200, await importer.progress(input?.document, input?.reviewed_plan));
      if (applying) throw new ImportError(409, "Another import is applying");
      applying = true;
      try {
        const result = await importer.apply(input?.document, input?.reviewed_plan);
        return send(response, result.applied ? 200 : result.interrupted ? 503 : 409, result);
      } finally { applying = false; }
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof ImportError ? error.status : 503,
        { error: error instanceof ImportError ? error.message : "Draft import is temporarily unavailable" });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.CONTENT_IMPORTER_PORT ?? 4340);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid CONTENT_IMPORTER_PORT");
  createContentImporter({ cmsOrigin: process.env.CMS_ORIGIN }).listen(port, "127.0.0.1");
}
