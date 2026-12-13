import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { cmsDraft, createFactoryReader, FactoryError } from "./factory.mjs";
import { fetchJson, origin } from "./http.mjs";
import { draftDigest, handoffs, handoffDraft, planHandoff, verifyHandoffReceipt } from "./handoffs.mjs";

const send = (res, status, data) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(data));

async function payload(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw new FactoryError(415, "Expected JSON");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw new FactoryError(413, "Factory request is too large");
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new FactoryError(400, "Invalid Factory JSON"); }
  if (!input || Array.isArray(input) || typeof input !== "object" ||
      Object.keys(input).some(key => !["run", "sha256", "reviewed_draft", "expected_draft_sha256"].includes(key)) ||
      (input.expected_draft_sha256!==undefined && (typeof input.expected_draft_sha256!=="string" ||
        !/^[a-f0-9]{64}$/u.test(input.expected_draft_sha256)))) throw new FactoryError(400, "Invalid Factory fields");
  return input;
}

export function createPublishingHouseServer({ cmsOrigin, factoryRoot, factoryCommit, databasePath }) {
  const base = origin(cmsOrigin);
  const factory = createFactoryReader({ factoryRoot, factoryCommit });
  const registry = handoffs(databasePath, base);
  let inFlight = 0;
  const server = createServer({ requestTimeout: 20_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { method, url, headers } = request;
      if (method === "GET" && url === "/health") return send(response, 200, { ready: true });
      const receipt = method === "GET" && /^\/v1\/handoffs\/([a-z0-9][a-z0-9-]{0,79})$/u.exec(url);
      if (!receipt && (method !== "POST" || !["/v1/preview", "/v1/draft", "/v1/plan"].includes(url))) return send(response, 404, { error: "Unknown publishing operation" });
      const credential = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(headers.authorization ?? "")?.[1];
      if (headers.origin || !credential) throw new FactoryError(401, "A CMS editorial operator is required");
      async function cms(path, body, hash, signal) {
        return fetchJson(base + path, {
          method: body ? "POST" : "GET",
          body: body && JSON.stringify(body), maxBytes: 2 * 1024 * 1024, ...(signal && { signal }),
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
      if (receipt) return send(response, 200, await verifyHandoffReceipt(receipt[1], cms, registry));
      const input = await payload(request);
      if (url === "/v1/draft" && input.reviewed_draft !== true) throw new FactoryError(400, "Confirm this exact draft handoff");
      if (inFlight >= 2) throw new FactoryError(429, "Wait for ongoing Factory verification");
      inFlight++;
      try {
        const candidate = await factory(input);
        if (url === "/v1/preview") return send(response, 200, candidate);
        const target = cmsDraft(candidate);
        if (url === "/v1/plan") return send(response,200,await planHandoff(target,cms,registry));
        if (input.expected_draft_sha256 && input.expected_draft_sha256 !== draftDigest(target)) throw new FactoryError(409,"The reviewed handoff plan changed");
        const draft = await handoffDraft(target, cms, registry);
        return send(response, draft.reused ? 200 : 201, draft);
      } finally { inFlight--; }
    } catch (error) {
      if (!response.destroyed) return send(response, error instanceof FactoryError ? error.status : 503,
        { error: error instanceof FactoryError ? error.message : "Publishing handoff is temporarily unavailable" });
    }
  });
  server.once("close", () => registry.close());
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PUBLISHING_HOUSE_PORT ?? 4337);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid PUBLISHING_HOUSE_PORT");
  createPublishingHouseServer({
    cmsOrigin: process.env.CMS_ORIGIN, factoryRoot: process.env.PUBLISHING_FACTORY_ROOT, factoryCommit: process.env.PUBLISHING_FACTORY_COMMIT,
    databasePath: process.env.PUBLISHING_HOUSE_DB_PATH ?? ".data/publishing-house.sqlite",
  }).listen(port, "127.0.0.1");
}
