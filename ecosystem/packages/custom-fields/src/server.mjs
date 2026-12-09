import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { InvalidFields, isObject, validateFields } from "./fields.mjs";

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

export function createValidationServer({ bearer } = {}) {
  if (typeof bearer !== "string" || bearer.length < 32) throw new Error("Set FIELD_VALIDATION_BEARER to at least 32 characters.");
  const expected = digest("Bearer " + bearer);
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (request, response) => {
    if (request.method === "GET" && request.url === "/health") return send(response, 200, { ready: true });
    if (request.headers.origin || !timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
      return send(response, 401, { error: "A connector bearer is required." });
    }
    if (request.method !== "POST" || request.url !== "/v1/validate") return send(response, 404, { error: "Unknown operation." });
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
      if (!isObject(body) || Object.keys(body).length !== 2 || !Object.hasOwn(body, "definition") || !Object.hasOwn(body, "values")) {
        return send(response, 400, { error: "Expected definition and values." });
      }
      try {
        const result = validateFields(body.definition, body.values);
        return send(response, 200, { valid: true, references: result.references.length });
      } catch (error) {
        if (!(error instanceof InvalidFields)) throw error;
        return send(response, 200, { valid: false, path: error.path.slice(0, 512), error: error.message.slice(0, 1024) });
      }
    } catch {
      if (!response.destroyed) return send(response, 400, { error: "Malformed validation request." });
    }
  });
  server.maxConnections = 32;
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createValidationServer({ bearer: process.env.FIELD_VALIDATION_BEARER });
  const host = process.env.FIELD_VALIDATION_HOST ?? "127.0.0.1";
  const port = Number(process.env.FIELD_VALIDATION_PORT ?? 4322);
  server.listen(port, host, () => console.log("Custom Fields validation listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
