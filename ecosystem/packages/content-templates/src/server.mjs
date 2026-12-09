import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { InvalidTemplate, prepareTemplate } from "./templates.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const maxBody = 128 * 1024;

function send(response, status, data, headers = {}) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body), "x-content-type-options": "nosniff", ...headers,
  });
  response.end(body);
}

export function createTemplateServer({ bearer } = {}) {
  if (typeof bearer !== "string" || bearer.length < 32) throw new Error("Set TEMPLATE_BEARER to at least 32 characters.");
  const expected = digest("Bearer " + bearer);
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (request, response) => {
    if (request.method === "GET" && request.url === "/health") return send(response, 200, { ready: true });
    if (request.headers.origin || !timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
      return send(response, 401, { error: "A connector bearer is required." });
    }
    if (request.method !== "POST" || request.url !== "/v1/preview") return send(response, 404, { error: "Unknown operation." });
    if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return send(response, 415, { error: "Expected application/json." });
    }
    if (Number(request.headers["content-length"]) > maxBody) {
      return send(response, 413, { error: "Request exceeds 128 KiB." }, { connection: "close" });
    }
    let size = 0;
    const chunks = [];
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBody) return send(response, 413, { error: "Request exceeds 128 KiB." }, { connection: "close" });
        chunks.push(chunk);
      }
      const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      if (!body || typeof body !== "object" || Object.keys(body).length !== 3 ||
          !["definition", "inputs", "slug"].every((key) => Object.hasOwn(body, key))) {
        return send(response, 400, { error: "Expected definition, inputs and slug." });
      }
      try {
        const entry = prepareTemplate(body.definition, body.inputs, body.slug);
        return send(response, 200, { valid: true, entry });
      } catch (error) {
        if (!(error instanceof InvalidTemplate)) throw error;
        return send(response, 200, { valid: false, error: error.message.slice(0, 1024) });
      }
    } catch {
      if (!response.destroyed) return send(response, 400, { error: "Malformed validation request." });
    }
  });
  server.maxConnections = 32;
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createTemplateServer({ bearer: process.env.TEMPLATE_BEARER });
  const host = process.env.TEMPLATE_HOST ?? "127.0.0.1";
  const port = Number(process.env.TEMPLATE_PORT ?? 4323);
  server.listen(port, host, () => console.log("Content Templates listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
