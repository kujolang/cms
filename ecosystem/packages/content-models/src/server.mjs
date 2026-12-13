import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { createModelEditor, ModelError } from "./models.mjs";

const siteFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/editor.mjs", ["editor.mjs", "text/javascript; charset=utf-8"]],
  ["/editor.css", ["editor.css", "text/css; charset=utf-8"]],
  ["/fields.mjs", ["../src/fields.mjs", "text/javascript; charset=utf-8"]],
]);

function result(response, status, data, mime = "application/json; charset=utf-8") {
  return response.writeHead(status, {
    "Content-Type": mime, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  }).end(typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
}

async function payload(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new ModelError(415, "Expected application/json");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 65_536) throw new ModelError(413, "Model body is too large");
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ModelError(400, "Invalid JSON body"); }
}

export function createContentModelsServer({ cmsOrigin, editorOrigin }) {
  const base = origin(cmsOrigin);
  const site = origin(editorOrigin);
  const assets = new Map([...siteFiles].map(([path, [name, mime]]) =>
    [path, { mime, bytes: readFileSync(new URL("../public/" + name, import.meta.url)) }]));
  let pendingWrite = false;
  return createServer({ requestTimeout: 20000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (headers.host !== new URL(site).host) throw new ModelError(421, "Unexpected editor host");
      if (method === "GET" && url === "/health") return result(response, 200, { ready: true });
      if (method === "GET" && assets.has(url)) {
        const file = assets.get(url);
        return result(response, 200, file.bytes, file.mime);
      }
      if (headers.origin && headers.origin !== site) throw new ModelError(403, "Unexpected editor origin");
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
      if (!token) throw new ModelError(401, "A CMS operator session is required");
      const signal = AbortSignal.timeout(12000);
      const cms = async (path, { method: action = "GET", payload: body, replay } = {}) => {
        const reply = await fetchJson(base + path, {
          method: action, signal, maxBytes: 4 * 1024 * 1024, body: body && JSON.stringify(body),
          headers: { "x-cms-session": token, ...(body && { "Content-Type": "application/json" }), ...(replay && { "Idempotency-Key": replay }) },
        });
        if (reply.status >= 400 && reply.status < 500) throw new ModelError(reply.status, "CMS could not allow that model operation");
        if (reply.status < 200 || reply.status >= 300 || reply.data?.ok !== true) throw new ModelError(503, "CMS model operations are unavailable");
        return reply.data.data;
      };
      const identity = await cms("/v1/auth/me");
      const actor = identity.user;
      if (!identity.authenticated || actor?.status !== "active" ||
          !actor.permissions?.some(permission => ["*", "admin.*", "admin.settings"].includes(permission))) {
        throw new ModelError(403, "CMS settings permission is required");
      }
      const plugins = await cms("/v1/extensions/catalog");
      if (!plugins.plugins?.some(item => item.status === "active" && item.manifest?.key === "content_models")) {
        throw new ModelError(404, "Content Models is inactive");
      }
      const editor = createModelEditor(cms);
      if (method === "GET" && url === "/v1/models") return result(response, 200, await editor.workspace());
      if (method === "POST" && url === "/v1/models/sample") return result(response, 200, editor.sample(await payload(request)));
      if (method === "POST" && url === "/v1/models/preview") return result(response, 200, await editor.preview(await payload(request)));
      if (method === "POST" && url === "/v1/models/migration-preview") {
        return result(response, 200, await editor.previewRename(await payload(request)));
      }
      if (method === "POST" && url === "/v1/models/apply") {
        const input = await payload(request);
        if (pendingWrite) throw new ModelError(409, "Another model write is in progress");
        pendingWrite = true;
        try { return result(response, 200, await editor.apply(input?.model, input?.token)); }
        finally { pendingWrite = false; }
      }
      return result(response, 404, { error: "Unknown model operation" });
    } catch (error) {
      if (!response.destroyed) return result(response, error instanceof ModelError ? error.status : 503,
        { error: error instanceof ModelError ? error.message : "Model service is temporarily unavailable" });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.MODELS_PORT ?? 4331);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid MODELS_PORT");
  createContentModelsServer({
    cmsOrigin: process.env.CMS_ORIGIN, editorOrigin: process.env.MODELS_ORIGIN ?? "http://127.0.0.1:" + port,
  }).listen(port, "127.0.0.1");
}
