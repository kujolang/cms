import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openLearning, LearningError, permits, projectCourse } from "./learning.mjs";
import { fetchJson, origin } from "./http.mjs";

const digest = (value) => createHash("sha256").update(value).digest();
const LIMIT = 64 * 1024;
function send(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { "cache-control": "no-store", "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(body), ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new LearningError(415, "Expected application/json.");
  }
  if (Number(request.headers["content-length"]) > LIMIT) throw new LearningError(413, "Request exceeds 64 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw new LearningError(413, "Request exceeds 64 KiB.");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new LearningError(400, "Malformed JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new LearningError(400, "Unsupported learning fields.");
  }
  return data;
}

const clean = (value) => String(value).replace(/[&<>"']/gu, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export function createLearningServer({
  cmsOrigin, membershipsOrigin, statusBearer, databasePath = ".data/learning.sqlite", now,
} = {}) {
  const base = origin(cmsOrigin);
  const membership = membershipsOrigin ? origin(membershipsOrigin) : null;
  if (typeof statusBearer !== "string" || statusBearer.length < 32) throw new Error("Set a dedicated Learning Management status bearer.");
  const status = digest("Bearer " + statusBearer);
  const store = openLearning({ path: databasePath, now });

  async function cms(path, session) {
    const reply = await fetchJson(base + path, { maxBytes: 3 * 1024 * 1024, cache: "no-store",
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status !== 200 || reply.data?.ok !== true) throw new LearningError(reply.status === 200 ? 503 : reply.status, "CMS access failed.");
    return reply.data.data;
  }
  async function active() {
    const catalog = await cms("/v1/extensions/catalog");
    if (!catalog.plugins?.some((item) => item.status === "active" && item.manifest?.key === "learning_management")) {
      throw new LearningError(404, "Learning Management is inactive.");
    }
  }
  async function course(key, session) {
    const row = await cms("/v1/entries/by-slug/course/" + encodeURIComponent(key), session);
    return projectCourse(row, Boolean(session));
  }
  async function eligible(outline, session) {
    if (!outline.tiers.length) return;
    if (!membership) throw new LearningError(503, "Membership verification is unavailable.");
    const reply = await fetchJson(membership + "/v1/account", { maxBytes: 256 * 1024, cache: "no-store",
      headers: { authorization: "Bearer " + session } });
    if ([401, 403, 404].includes(reply.status)) throw new LearningError(403, "The required course membership is inactive.");
    if (reply.status !== 200 || !Array.isArray(reply.data?.tiers) || reply.data.tiers.length > 100) {
      throw new LearningError(503, "Membership verification is unavailable.");
    }
    if (!reply.data.tiers.some((item) => typeof item?.key === "string" && outline.tiers.includes(item.key))) {
      throw new LearningError(403, "The required course membership is inactive.");
    }
  }
  async function catalog() {
    const payload = await cms("/v1/entries?content_type=course&status=published&limit=100&fields=id,content_type_key,slug,status,title,excerpt,meta_json");
    const courses = [];
    for (const row of payload.items) {
      try { courses.push(projectCourse(row)); }
      catch (error) { if (!(error instanceof LearningError)) throw error; }
    }
    return { courses, truncated: payload.total > payload.items.length };
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.length > 1200) throw new LearningError(400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      const courseKey = /^\/v1\/courses\/([a-z][a-z0-9_-]{0,63})$/u.exec(pathname);
      if (method === "GET" && (pathname === "/v1/courses" || courseKey)) {
        await active();
        return send(response, 200, courseKey ? await course(courseKey[1]) : await catalog());
      }
      const bearer = request.headers.authorization ?? "";
      if (request.headers.origin) throw new LearningError(401, "Use a trusted server or CLI.");
      if (method === "GET" && pathname === "/v1/status") {
        if (!timingSafeEqual(digest(bearer), status)) throw new LearningError(401, "The status bearer is required.");
        return send(response, 200, store.stats());
      }
      const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(bearer)?.[1];
      if (!session) throw new LearningError(401, "A CMS user session is required.");
      const identity = await cms("/v1/auth/me", session);
      const actor = identity.user;
      if (!identity.authenticated || !Number.isSafeInteger(actor?.id) || actor.id <= 0 || actor.status !== "active") {
        throw new LearningError(401, "The CMS session is inactive.");
      }

      const author = /^\/v1\/admin\/courses\/([a-z][a-z0-9_-]{0,63})\/lessons\/([a-z][a-z0-9_-]{0,63})$/u.exec(pathname);
      if (author && (method === "GET" || method === "POST")) {
        if (!permits(actor, "learning.manage")) throw new LearningError(403, "Learning manager permission is required.");
        const outline = await course(author[1], session);
        if (method === "GET") return send(response, 200, store.inspect(actor, outline, author[2]));
        return send(response, 200, store.author(actor, outline, author[2], await read(request, ["expected_version", "body", "quiz"])));
      }
      const certificate = /^\/v1\/certificates\/([a-f0-9-]{36})$/u.exec(pathname);
      if (certificate && method === "GET") {
        const format = searchParams.get("format") ?? "json";
        if (!["json", "html"].includes(format) || searchParams.size > Number(searchParams.has("format"))) {
          throw new LearningError(400, "Choose one certificate format, json or html.");
        }
        const record = store.certificate(actor, certificate[1]);
        if (format === "json") return send(response, 200, record);
        const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
          'Course completion certificate</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style></head><body><main><h1>Course completion certificate</h1><p>' + clean(record.recipient) +
          " completed " + clean(record.course_title) + ".</p><p>Issued " + clean(new Date(record.issued_at).toISOString()) +
          ".</p><p>Certificate ID: " + clean(record.id) + "</p></main></body></html>";
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(body),
          "cache-control": "no-store", "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'sha256-lynkxtYW0IIyELEyekKma51Onq/dM66BwWz/+qkyDGs='; base-uri 'none'; frame-ancestors 'none'" });
        return response.end(body);
      }

      const learner = /^\/v1\/courses\/([a-z][a-z0-9_-]{0,63})\/(enroll|progress|certificate)$/u.exec(pathname);
      const lesson = /^\/v1\/courses\/([a-z][a-z0-9_-]{0,63})\/lessons\/([a-z][a-z0-9_-]{0,63})(?:\/(quiz|complete))?$/u.exec(pathname);
      if (!learner && !lesson) return send(response, 404, { error: "Unknown learning operation." });
      await active();
      const outline = await course((learner ?? lesson)[1]);
      await eligible(outline, session);
      if (method === "POST" && learner?.[2] === "enroll") {
        const record = store.enroll(actor, outline);
        return send(response, record.reused ? 200 : 201, record);
      }
      if (method === "GET" && learner?.[2] === "progress") {
        const numeric = (name,fallback) => {
          const raw = searchParams.get(name);
          if (raw === null) return fallback;
          if (!/^\d{1,5}$/u.test(raw)) throw new LearningError(400,"Invalid attempt page.");
          return Number(raw);
        };
        if (new Set(searchParams.keys()).size !== searchParams.size ||
            [...searchParams.keys()].some(key => !["lesson", "result", "scope", "limit", "offset"].includes(key))) {
          throw new LearningError(400, "Unknown or repeated query filter.");
        }
        return send(response,200,store.progress(actor,outline,{lessonKey:searchParams.get("lesson") ?? "",
          result:searchParams.get("result") ?? "",scope:searchParams.get("scope") ?? "all",limit:numeric("limit",100),offset:numeric("offset",0)}));
      }
      if (method === "POST" && learner?.[2] === "certificate") {
        const record = store.issue(actor, outline);
        return send(response, record.reused ? 200 : 201, record);
      }
      if (method === "GET" && lesson && !lesson[3]) return send(response, 200, store.lesson(actor, outline, lesson[2]));
      if (method === "POST" && lesson?.[3] === "quiz") {
        return send(response, 201, store.quiz(actor, outline, lesson[2], await read(request, ["expected_version", "answers"])));
      }
      if (method === "POST" && lesson?.[3] === "complete") {
        const input = await read(request, ["expected_version"]);
        return send(response, 200, store.mark(actor, outline, lesson[2], input.expected_version));
      }
      return send(response, 404, { error: "Unknown learning operation." });
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof LearningError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Learning Management is temporarily unavailable." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createLearningServer({
    cmsOrigin: process.env.LEARNING_CMS_ORIGIN ?? "http://127.0.0.1:4200",
    membershipsOrigin: process.env.LEARNING_MEMBERSHIPS_ORIGIN,
    statusBearer: process.env.LEARNING_STATUS_BEARER, databasePath: process.env.LEARNING_DATABASE_PATH,
  });
  const host = process.env.LEARNING_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.LEARNING_PORT ?? 4333), host, () => console.log("Learning Management listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
