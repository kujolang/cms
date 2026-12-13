import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fetchJson, origin } from "./http.mjs";
import { maxDocumentCharacters } from "../public/blocks.mjs";
import { pageEditor, PageError } from "./pages.mjs";

const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/editor.mjs", ["editor.mjs", "text/javascript; charset=utf-8"]],
  ["/block-fields.mjs", ["block-fields.mjs", "text/javascript; charset=utf-8"]],
  ["/blocks.mjs", ["blocks.mjs", "text/javascript; charset=utf-8"]],
  ["/page-builder.css", ["page-builder.css", "text/css; charset=utf-8"]],
  ["/blocks.css", ["blocks.css", "text/css; charset=utf-8"]],
]);
const imageTypes = new Map([["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
  ["gif", "image/gif"], ["webp", "image/webp"]]);
// JSON may use three UTF-8 bytes per UTF-16 code unit. Leave room for the save envelope.
const maxCompositionBytes = maxDocumentCharacters * 3 + 1024;
const maxPreviewImageBytes = 4 * 1024 * 1024;

function send(response, status, value, mime = "application/json; charset=utf-8") {
  return response.writeHead(status, { "Content-Type": mime, "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  }).end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

async function read(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new PageError(415, "Expected JSON");
  if (Number(request.headers["content-length"]) > maxCompositionBytes) throw new PageError(413, "Draft composition is too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxCompositionBytes) throw new PageError(413, "Draft composition is too large");
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new PageError(400, "Invalid draft composition JSON"); }
}

async function previewImage(cms, objectKey, extension) {
  const mime = imageTypes.get(extension);
  // Only the CMS filesystem file route supplies preview bytes. Draft URLs are never fetched.
  const reply = await fetchJson(cms + "/v1/media/files/" + objectKey,
    { maxBytes: Math.ceil(maxPreviewImageBytes / 3) * 4 + 2048 });
  if (reply.status === 404) throw new PageError(404, "CMS image was not found");
  const file = reply.data?.data;
  const size = file?.size_bytes;
  if (reply.status !== 200 || reply.data?.ok !== true || file?.object_key !== objectKey || file.mime_type !== mime ||
      !Number.isSafeInteger(size) || size < 1 || size > maxPreviewImageBytes ||
      typeof file.data_base64 !== "string" || file.data_base64.length !== Math.ceil(size / 3) * 4) {
    throw new PageError(503, "CMS image is unavailable for preview");
  }
  const bytes = Buffer.from(file.data_base64, "base64");
  if (bytes.length !== size || bytes.toString("base64") !== file.data_base64) throw new PageError(503, "CMS image bytes are invalid");
  return { bytes, mime };
}

export function createPageBuilder({ cmsOrigin, editorOrigin }) {
  const cms = origin(cmsOrigin);
  const site = origin(editorOrigin);
  const host = new URL(site).host;
  const assets = new Map([...files].map(([url, [file, mime]]) => [url, {
    bytes: readFileSync(new URL("../public/" + file, import.meta.url)), mime,
  }]));
  const writing = new Set();
  return createServer({ requestTimeout: 12000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (headers.host !== host) throw new PageError(421, "Use the configured editor host");
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      if (method === "GET" && assets.has(url)) {
        const asset = assets.get(url);
        return send(response, 200, asset.bytes, asset.mime);
      }
      const image = /^\/media\/([a-f0-9]{32}\.(png|jpe?g|gif|webp))$/u.exec(url ?? "");
      if (method === "GET" && image) {
        const asset = await previewImage(cms, image[1], image[2]);
        return send(response, 200, asset.bytes, asset.mime);
      }
      const id = /^\/v1\/drafts\/([1-9][0-9]{0,13})$/u.exec(url ?? "")?.[1];
      if (!id || !["GET","POST"].includes(method)) throw new PageError(404, "Unknown page operation");
      if (headers.origin && headers.origin !== site) throw new PageError(403, "Unexpected editor origin");
      const token = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
      if (!token) throw new PageError(401, "A CMS editor session is required");
      async function api(path, verb = "GET", body) {
        const result = await fetchJson(cms + path, {
          method: verb, body: body && JSON.stringify(body), maxBytes: 2 * 1024 * 1024,
          headers: { "x-cms-session": token, ...(body && { "Content-Type": "application/json" }) },
        });
        if (result.status >= 400 && result.status < 500) throw new PageError(result.status, "CMS could not allow the draft operation");
        if (result.status !== 200 || result.data?.ok !== true) throw new PageError(503, "CMS page composition is unavailable");
        return result.data.data;
      }
      const profile = await api("/v1/auth/me");
      const user = profile.user;
      if (!profile.authenticated || user?.status !== "active" ||
          !user.permissions?.some(permission => ["*", "entries.*", "entries.write", "page_builder.edit"].includes(permission))) {
        throw new PageError(403, "CMS entry editing permission is required");
      }
      const plugins = await api("/v1/extensions/catalog");
      if (!plugins.plugins?.some(item => item.status === "active" && item.manifest?.key === "page_builder")) {
        throw new PageError(404, "Page Builder is inactive");
      }
      const draft = pageEditor(api);
      if (method === "GET") return send(response, 200, await draft.get(id));
      const result = await read(request);
      if (writing.has(id)) throw new PageError(409, "Another composition is being saved");
      writing.add(id);
      try { return send(response, 200, await draft.save(id, result)); }
      finally { writing.delete(id); }
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof PageError ? error.status : 503,
        { error: error instanceof PageError ? error.message : "Page Builder is unavailable" });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PAGE_BUILDER_PORT ?? 4341);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid PAGE_BUILDER_PORT");
  createPageBuilder({ cmsOrigin: process.env.CMS_ORIGIN,
    editorOrigin: process.env.PAGE_BUILDER_ORIGIN ?? "http://127.0.0.1:" + port,
  }).listen(port, "127.0.0.1");
}
