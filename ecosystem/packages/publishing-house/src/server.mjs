import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { cmsDraft, createFactoryReader, FactoryError } from "./factory.mjs";
import { fetchJson, origin } from "./http.mjs";

const send = (res, status, data) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(data));

async function payload(request) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") throw new FactoryError(415, "Expected JSON");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw new FactoryError(413, "Factory request is too large");
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new FactoryError(400, "Invalid Factory JSON"); }
  if (!input || Array.isArray(input) || typeof input !== "object" ||
      Object.keys(input).some(key => !["run", "sha256", "reviewed_draft"].includes(key))) throw new FactoryError(400, "Invalid Factory fields");
  return input;
}

export function createPublishingHouseServer({ cmsOrigin, factoryRoot, factoryCommit }) {
  const base = origin(cmsOrigin);
  const factory = createFactoryReader({ factoryRoot, factoryCommit });
  let inFlight = 0;
  return createServer({ requestTimeout: 20_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      if (method !== "POST" || !["/v1/preview", "/v1/draft"].includes(url)) return send(response, 404, { error: "Unknown publishing operation" });
      const credential = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
      if (headers.origin || !credential) throw new FactoryError(401, "A CMS editorial operator is required");
      async function cms(path, body, hash) {
        return fetchJson(base + path, {
          method: body ? "POST" : "GET",
          body: body && JSON.stringify(body), maxBytes: 2 * 1024 * 1024,
          headers: { "x-cms-session": credential, ...(body && { "Content-Type": "application/json" }), ...(hash && { "Idempotency-Key": hash }) },
        });
      }
      const session = await cms("/v1/auth/me");
      const user = session.data?.data?.user;
      if (session.data?.data?.authenticated !== true || user?.status !== "active" ||
          !user.permissions?.some(permission => ["*", "publishing.*", "publishing.review"].includes(permission))) {
        throw new FactoryError(403, "Publishing review permission is required");
      }
      const catalog = await cms("/v1/extensions/catalog");
      if (!catalog.data?.data?.plugins?.some(item => item.status === "active" && item.manifest?.key === "publishing_house")) {
        throw new FactoryError(404, "Publishing House is inactive");
      }
      const input = await payload(request);
      if (url === "/v1/draft" && input.reviewed_draft !== true) throw new FactoryError(400, "Confirm this exact draft handoff");
      if (inFlight >= 2) throw new FactoryError(429, "Wait for ongoing Factory verification");
      let candidate;
      inFlight++;
      try { candidate = await factory(input); }
      finally { inFlight--; }
      if (url === "/v1/preview") return send(response, 200, candidate);
      const draft = cmsDraft(candidate);
      const existing = await cms("/v1/entries/by-slug/article/" + draft.slug);
      if (existing.status === 200) {
        const row = existing.data?.data;
        const source = JSON.parse(row?.meta_json ?? "{}").publishing_house;
        if (source?.package_sha256 === candidate.provenance.package_sha256 && row?.status === "draft") {
          return send(response, 200, { id: row.id, status: row.status, reused: true });
        }
        throw new FactoryError(409, "CMS already has a different or published entry for this run");
      }
      if (existing.status !== 404) throw new FactoryError(503, "CMS could not check the draft");
      const created = await cms("/v1/entries", draft, candidate.provenance.package_sha256);
      if (created.status !== 201 || created.data?.data?.status !== "draft") {
        throw new FactoryError(created.status >= 400 && created.status < 500 ? created.status : 503, "CMS did not admit the draft");
      }
      return send(response, 201, { id: created.data.data.id, status: "draft", reused: false });
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof FactoryError ? error.status : 503,
        { error: error instanceof FactoryError ? error.message : "Publishing handoff is temporarily unavailable" });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PUBLISHING_HOUSE_PORT ?? 4337);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid PUBLISHING_HOUSE_PORT");
  createPublishingHouseServer({
    cmsOrigin: process.env.CMS_ORIGIN, factoryRoot: process.env.PUBLISHING_FACTORY_ROOT, factoryCommit: process.env.PUBLISHING_FACTORY_COMMIT,
  }).listen(port, "127.0.0.1");
}
