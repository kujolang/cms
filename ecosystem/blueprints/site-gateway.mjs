import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function origin(value) {
  const url = new URL(value);
  if (!(url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid trusted site origin");
  return url.origin;
}

async function payload(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > 32 * 1024) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createSiteGateway({ siteOrigin, theme, routes }) {
  const site = origin(siteOrigin);
  const frontend = origin(theme);
  const allowedPath = /^\/(?:[a-zA-Z0-9._-]+\/?)*$/u;
  if (!Array.isArray(routes) || routes.length > 30 ||
      routes.some(rule => !allowedPath.test(rule.path) || !allowedPath.test(rule.targetPath) ||
        !Array.isArray(rule.methods) || rule.methods.some(method => !["GET","HEAD","POST"].includes(method)))) {
    throw new Error("Invalid site gateway route map");
  }
  const endpoints = new Map(routes.map(rule => [rule.path, { ...rule, service: origin(rule.service) }]));
  if (endpoints.size !== routes.length) throw new Error("Duplicate site gateway route");
  const server = createServer({ requestTimeout: 7000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    const fail = (status, message) => {
      response.writeHead(status, { "Content-Type": "text/plain", "Cache-Control": "no-store",
        ...(status === 413 && { Connection: "close" }) }).end(message);
    };
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || /[\\\u0000-\u0020]/u.test(request.url) ||
          request.url.length > 4096) return fail(400, "Invalid site path.");
      const incoming = new URL(request.url, site);
      const rule = endpoints.get(incoming.pathname);
      const method = request.method;
      if (!(rule ? rule.methods.includes(method) : ["GET","HEAD"].includes(method))) return fail(405, "Method not allowed.");
      const headers = {};
      let body;
      if (method === "POST") {
        if (request.headers.origin !== site) return fail(403, "Submit from the configured site.");
        const type = request.headers["content-type"];
        if (typeof type !== "string" || !/^(application\/json|application\/x-www-form-urlencoded)(?:;|$)/iu.test(type)) {
          return fail(415, "Unsupported form encoding.");
        }
        headers["Content-Type"] = type;
        headers.Origin = site;
        body = await payload(request);
        if (!body) return fail(413, "Submission is too large.");
      }
      const path = (rule ? rule.targetPath : incoming.pathname) + incoming.search;
      const upstream = await fetch((rule?.service ?? frontend) + path, {
        method, headers, ...(body && { body }), redirect: "manual", signal: AbortSignal.timeout(8000),
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        await upstream.body?.cancel();
        return fail(502, "Upstream redirect requires a site route.");
      }
      const outgoing = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
      for (const header of ["content-type", "content-security-policy", "referrer-policy", "x-frame-options", "permissions-policy", "content-language"]) {
        const value = upstream.headers.get(header);
        if (value) outgoing[header] = value;
      }
      if (method === "HEAD" || !upstream.body) {
        await upstream.body?.cancel();
        response.writeHead(upstream.status, outgoing).end();
        return;
      }
      const chunks = [];
      let length = 0;
      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > 5 * 1024 * 1024) {
            await reader.cancel();
            return fail(502, "Site response exceeds the gateway limit.");
          }
          chunks.push(Buffer.from(value));
        }
      } finally { reader.releaseLock(); }
      response.writeHead(upstream.status, { ...outgoing, "content-length": length }).end(Buffer.concat(chunks));
    } catch {
      if (!response.headersSent) fail(502, "Site service unavailable.");
      else response.destroy();
    }
  });
  server.maxConnections = 64;
  return server;
}


if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(config.port ?? 4381);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid loopback port");
  const server = createSiteGateway(config);
  server.listen(port, "127.0.0.1", () => console.log(`Site gateway listening on http://127.0.0.1:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
