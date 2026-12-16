import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { administrator, categories, check, JobError, openApplications, positive, publicEmployer, publicJob, slug, submission, workplaces } from "./jobs.mjs";
import { fetchJson, origin } from "./http.mjs";

const searchKey = value => value.normalize("NFC").toLowerCase().normalize("NFC");

const digest = (value) => createHash("sha256").update(value).digest();
const json = "application/json; charset=utf-8";
const html = "text/html; charset=utf-8";
const esc = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function send(response, status, data, type = json) {
  const body = type === json ? JSON.stringify(data) : data;
  response.writeHead(status, { "cache-control": "no-store", "content-type": type, "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'sha256-lynkxtYW0IIyELEyekKma51Onq/dM66BwWz/+qkyDGs='; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...(status === 413 ? { connection: "close" } : {}) });
  response.end(body);
}

async function read(request, fields, allowForm = false) {
  const mime = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  const form = allowForm && mime === "application/x-www-form-urlencoded";
  if (!form && mime !== "application/json") throw new JobError(415, "Unsupported request body.");
  if (Number(request.headers["content-length"]) > 16_384) throw new JobError(413, "Request exceeds 16 KiB.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) throw new JobError(413, "Request exceeds 16 KiB.");
    chunks.push(chunk);
  }
  let data;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    if (form) {
      const params = new URLSearchParams(text);
      if (new Set(params.keys()).size !== params.size) throw new Error("Duplicate form field.");
      data = Object.fromEntries(params);
      if (data.consent === "true") data.consent = true;
    } else data = JSON.parse(text);
  } catch { throw new JobError(400, "Malformed request body."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))) {
    throw new JobError(400, "Unknown job board fields.");
  }
  return { data, form };
}



function page(title, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    "<title>" + esc(title) + "</title><style>*{box-sizing:border-box}\nbody{margin:0;background:#f3f6f3;color:#1c352a;font:16px/1.55 system-ui,sans-serif}\nmain{width:min(44rem,96%);margin:clamp(12px,5vw,68px) auto;padding:clamp(16px,5vw,48px);border:1px solid #d7e2da;border-radius:16px;background:white;overflow-wrap:anywhere}\nh1,h2,h3{line-height:1.2;letter-spacing:-.025em}h1{margin-top:0;font-size:clamp(1.6rem,5vw,2.2rem)}\nform,fieldset{min-width:0;display:grid;gap:16px;margin:20px 0}fieldset{padding:16px;border:1px solid #c5d3cb;border-radius:10px}\nlabel,legend{font-weight:600}label{min-width:0;display:block}\ninput,select,textarea,button{max-width:100%;font:inherit;color:inherit;accent-color:#17553d}\ninput:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{display:block;width:100%;min-height:46px;background:#fff;border-radius:7px;padding:9px 12px;border:1px solid #82968a;margin-top:6px}\ntextarea{resize:vertical;min-height:8em}input:is([type=checkbox],[type=radio]){width:18px;height:18px;vertical-align:middle}\nbutton{cursor:pointer;background:#18543c;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-weight:650;white-space:normal}\nbutton:hover{background:#103d2b}a{color:#15583f;text-underline-offset:3px}:focus-visible{outline:3px solid #3070a1;outline-offset:3px}\ntable{display:block;overflow:auto}th,td{text-align:left;padding:8px}form p{margin:0}</style></head><body><main><h1>" + esc(title) + "</h1>" + body + "</main></body></html>";
}

function number(value, fallback, maximum) {
  if (value === null) return fallback;
  const parsed = Number(value);
  check(/^\d{1,6}$/u.test(value) && Number.isSafeInteger(parsed) && parsed <= maximum, 400, "Invalid pagination.");
  return parsed;
}

function filters(query) {
  const text = searchKey((query.get("q") ?? "").trim());
  const workplace = query.get("workplace");
  const employment = query.get("employment");
  const employer = query.get("employer");
  const sort = query.get("sort") ?? "closing";
  check(text.length <= 100 && (!workplace || workplaces.has(workplace)) && (!employment || categories.has(employment)) &&
    (!employer || slug.test(employer)) && ["closing", "title"].includes(sort) &&
    new Set(query.keys()).size === query.size && [...query.keys()].every(key => ["q","workplace","employment","employer","sort","offset","limit"].includes(key)),
    400, "Invalid listing filters.");
  const limit = number(query.get("limit"), 25, 50);
  check(limit >= 1, 400, "Use a listing page size from 1 to 50.");
  return { text, workplace, employment, employer, sort, limit, offset: number(query.get("offset"), 0, 500) };
}

export function createJobBoardServer({
  cmsOrigin, publicOrigin, statusBearer, databasePath = ".data/job-board.sqlite",
  retentionDays = 90, noticeVersion = "applications-v1", noticeText, now = Date.now,
} = {}) {
  const cmsBase = origin(cmsOrigin);
  const site = origin(publicOrigin ?? cmsOrigin);
  if (typeof statusBearer !== "string" || statusBearer.length < 32 ||
      !Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 365 ||
      typeof noticeVersion !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(noticeVersion) ||
      typeof noticeText !== "string" || !noticeText.trim() || noticeText.length > 1000) {
    throw new Error("Set a dedicated status bearer, application privacy notice and retention period.");
  }
  const status = digest("Bearer " + statusBearer);
  const applications = openApplications({ path: databasePath, days: retentionDays, now });
  let minute = -1;
  let submissions = 0;
  const senders = new Map();
  let pending = 0;

  async function cms(path, { session, signal } = {}) {
    const reply = await fetchJson(cmsBase + path, { maxBytes: 4 * 1024 * 1024, signal, cache: "no-store",
      headers: session ? { "x-cms-session": session } : undefined });
    if (reply.status === 404) return null;
    if (reply.status !== 200 || reply.data?.ok !== true) throw new JobError(reply.status === 403 ? 403 : 503, "CMS data unavailable.");
    return reply.data.data;
  }

  async function active(signal) {
    const registry = await cms("/v1/extensions/catalog", { signal });
    check(registry?.plugins?.some((plugin) => plugin.status === "active" && plugin.manifest?.key === "job_board"),
      404, "Job Board is inactive.");
  }

  async function actor(request, signal) {
    const session = /^Bearer (cms_session_[a-f0-9]{64})$/u.exec(request.headers.authorization ?? "")?.[1];
    check(!request.headers.origin && session, 401, "A trusted CMS session is required.");
    const identity = await cms("/v1/auth/me", { session, signal });
    check(identity?.authenticated && positive(identity.user?.id) && identity.user.status === "active", 401, "The CMS session is inactive.");
    return { user: identity.user, session };
  }

  async function employer(key, signal) {
    return publicEmployer(await cms("/v1/entries/by-slug/employer_profile/" + key, { signal }));
  }

  async function detail(key, signal) {
    const row = await cms("/v1/entries/by-slug/job_listing/" + key, { signal });
    const job = publicJob(row, now());
    if (!job) return null;
    const profile = await employer(job.employer_slug, signal);
    if (!profile || Date.parse(job.closes_at) <= now()) return null;
    return { ...job, employer: profile, description: String(row.body ?? "").slice(0, 24_000) };
  }

  async function scan(type, signal) {
    const rows = [];
    const identifiers = new Set();
    let total;
    do {
      const batch = await cms("/v1/entries?status=published&content_type=" + type + "&limit=25&offset=" + rows.length +
        "&fields=id,content_type_key,slug,title,status,excerpt,meta_json", { signal });
      check(Array.isArray(batch?.items) && Number.isSafeInteger(batch.total) && batch.total <= 500 &&
        (total === undefined || total === batch.total) && rows.length + batch.items.length <= batch.total && batch.items.length <= 25,
        503, "Published catalog is too large or unavailable.");
      total = batch.total;
      if (!batch.items.length) break;
      for (const row of batch.items) {
        check(positive(row?.id) && !identifiers.has(row.id), 503, "Published catalog changed while loading.");
        identifiers.add(row.id);
        rows.push(row);
      }
    } while (rows.length < total);
    check(rows.length >= total, 503, "Published catalog could not finish loading.");
    return rows;
  }

  async function listings(input, signal) {
    const [jobs, companies] = await Promise.all([scan("job_listing", signal), scan("employer_profile", signal)]);
    const profiles = new Map(companies.map(publicEmployer).filter(Boolean).map((value) => [value.slug, value]));
    const time = now();
    const items = jobs.map((row) => publicJob(row, time)).filter(Boolean).flatMap((job) => {
      const profile = profiles.get(job.employer_slug);
      if (!profile || (input.employer && job.employer_slug !== input.employer) || (input.workplace && job.workplace !== input.workplace) ||
          (input.employment && job.employment !== input.employment) ||
          (input.text && ![job.title, job.location, profile.name].some((text) => searchKey(text).includes(input.text)))) return [];
      return [{ ...job, employer: profile }];
    }).sort((left, right) => (input.sort === "title" ? left.title.localeCompare(right.title, "en") : 0) ||
      Date.parse(left.closes_at) - Date.parse(right.closes_at) || left.id - right.id);
    const end = input.offset + input.limit;
    return { items: items.slice(input.offset, end), total: items.length, offset: input.offset, next_offset: end < items.length ? end : null };
  }

  function throttle(request) {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) { minute = current; submissions = 0; senders.clear(); }
    const key = request.socket.remoteAddress ?? "unknown";
    const count = senders.get(key) ?? 0;
    check(submissions < 80 && count < 8, 429, "Application requests are limited. Try again in a minute.");
    submissions += 1;
    senders.set(key, count + 1);
  }

  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      check(request.url?.startsWith("/") && !request.url.startsWith("//") && request.url.length <= 1200, 400, "Invalid request URL.");
      const { pathname, searchParams } = new URL(request.url, site);
      const method = request.method;
      if (method === "GET" && pathname === "/health") return send(response, 200, { ready: true });
      if (method === "GET" && pathname === "/v1/status") {
        check(!request.headers.origin && timingSafeEqual(digest(request.headers.authorization ?? ""), status), 401, "The status bearer is required.");
        return send(response, 200, { retention_days: retentionDays });
      }
      if (pending >= 24) return send(response, 429, { error: "Job Board is busy." });
      pending += 1;
      try {
        const signal = AbortSignal.timeout(7000);
        await active(signal);
        let match;
        if (method === "GET" && ["/v1/jobs", "/jobs"].includes(pathname)) {
          const result = await listings(filters(searchParams), signal);
          if (pathname === "/v1/jobs") return send(response, 200, result);
          const field = (key, title, values, optional = true) => '<label>' + title + ' <select name="' + key + '">' +
            (optional ? '<option value="">Any</option>' : '') +
            [...values].map((value) => '<option value="' + value + '"' + (searchParams.get(key) === value ? ' selected' : '') +
              '>' + value + '</option>').join("") + "</select></label>";
          const browse = '<form action="/jobs"><label>Search <input name="q" maxlength="100" value="' +
            esc(searchParams.get("q") ?? "") + '"></label> ' + field("workplace", "Workplace", workplaces) + " " +
            field("employment", "Employment", categories) + " " +
            field("sort", "Sort", ["closing", "title"], false) +
            ' <label>Employer slug <input name="employer" maxlength="160" value="' + esc(searchParams.get("employer") ?? "") +
            '"></label> <button>Find jobs</button></form>';
          const links = result.items.map((job) => '<li><a href="/jobs/' + esc(job.slug) + '">' + esc(job.title) +
            "</a> · " + esc(job.employer.name) + " · " + esc(job.location) + "</li>").join("");
          const nextQuery = new URLSearchParams(searchParams);
          if (result.next_offset !== null) nextQuery.set("offset", String(result.next_offset));
          const next = result.next_offset !== null ? '<p><a href="/jobs?' + esc(nextQuery.toString()) + '">More jobs</a></p>' : "";
          return send(response, 200, page("Open jobs", browse + (links ? "<ul>" + links + "</ul>" : "<p>No open jobs found.</p>") + next), html);
        }
        match = /^\/v1\/employers\/([a-z0-9][a-z0-9-]{0,159})$/u.exec(pathname);
        if (match && method === "GET") {
          const profile = await employer(match[1], signal);
          check(profile, 404, "Published employer was not found.");
          return send(response, 200, { employer: profile });
        }
        match = /^\/(v1\/)?jobs\/([a-z0-9][a-z0-9-]{0,159})(?:\/(apply|applications))?$/u.exec(pathname);
        if (match && method === "GET" && !match[3]) {
          const job = await detail(match[2], signal);
          check(job, 404, "Open listing was not found.");
          const privacy = { notice_version: noticeVersion, notice: noticeText, retention_days: retentionDays };
          if (match[1]) return send(response, 200, { job, application: privacy });
          const summary = "<p>" + esc(job.employer.name) + " · " + esc(job.location) + " · " + esc(job.employment) + " · " + esc(job.workplace) + "</p>";
          const paragraphs = job.description.split(/\n\s*\n/u).map((value) => "<p>" + esc(value) + "</p>").join("");
          const form = '<h2>Apply</h2><p>' + esc(noticeText) + "</p><p>Applications are retained for " + retentionDays + " days.</p>" +
            '<form method="post" action="/jobs/' + esc(job.slug) + '/apply"><input type="hidden" name="request_id" value="' +
            randomUUID() + '"><input type="hidden" name="notice_version" value="' + esc(noticeVersion) +
            '"><label>Name <input name="name" maxlength="120" autocomplete="name" required></label><br>' +
            '<label>Email <input name="email" maxlength="254" type="email" autocomplete="email" required></label><br>' +
            '<label>Application <textarea name="message" minlength="5" maxlength="3000" required></textarea></label><br>' +
            '<label><input name="consent" value="true" type="checkbox" required> I agree to the application privacy notice.</label><br>' +
            "<button>Submit application</button></form>";
          return send(response, 200, page(job.title, summary + paragraphs + form), html);
        }
        if (match && method === "POST" && ((!match[1] && match[3] === "apply") || (match[1] && match[3] === "applications"))) {
          check(!request.headers.origin || request.headers.origin === site, 403, "Submit from this job board.");
          throttle(request);
          const { data, form } = await read(request, ["request_id", "name", "email", "message", "consent", "notice_version"], !match[1]);
          const input = submission(data, noticeVersion);
          const job = await detail(match[2], signal);
          check(job && Date.parse(job.closes_at) > now(), 404, "Open listing was not found.");
          const result = applications.apply(job.id, input);
          return form ? send(response, 202, page("Application received", "<p>Receipt " + esc(result.receipt) + "</p>"), html)
            : send(response, 202, result);
        }

        const admin = /^\/v1\/admin\/jobs\/([1-9]\d{0,14})\/(scope|retention|applications|overview)(?:\/([a-f0-9-]{36}))?$/u.exec(pathname);
        if (!admin) return send(response, 404, { error: "Unknown job board operation." });
        const { user, session } = await actor(request, signal);
        const jobId = Number(admin[1]);
        const operation = admin[2];
        const applicationId = admin[3];
        if (operation === "scope" && !applicationId && method === "POST") {
          check(administrator(user), 403, "CMS administration permission is required.");
          const { data } = await read(request, ["user_id", "enabled"]);
          check(positive(data.user_id) && typeof data.enabled === "boolean", 400, "Provide a CMS user ID and boolean scope.");
          if (data.enabled) {
            const row = await cms("/v1/entries/" + jobId, { session, signal });
            check(row?.content_type_key === "job_listing", 404, "Job listing was not found.");
          }
          return send(response, 200, applications.grant(user, jobId, data.user_id, data.enabled));
        }
        if (operation === "retention" && !applicationId && method === "POST") {
          const { data } = await read(request, ["apply"]);
          check(data.apply === undefined || typeof data.apply === "boolean", 400, "Specify a boolean or omit apply for a preview.");
          return send(response, 200, applications.retain(user, jobId, data.apply === true));
        }
        if (operation === "overview" && !applicationId && method === "GET") return send(response, 200, applications.overview(user, jobId));
        if (operation === "applications" && method === "GET") {
          if (!applicationId && (new Set(searchParams.keys()).size !== searchParams.size ||
              [...searchParams.keys()].some(key => !["offset", "status", "limit"].includes(key)))) {
            throw new JobError(400, "Applicant filters may only be supplied once.");
          }
          const result = applicationId ? applications.detail(user, jobId, applicationId)
            : applications.list(user, jobId, number(searchParams.get("offset"), 0, 3000), searchParams.get("status"), number(searchParams.get("limit"), 50, 50));
          return send(response, 200, result);
        }
        if (operation === "applications" && applicationId && method === "PATCH") {
          const { data } = await read(request, ["expected_version", "status"]);
          return send(response, 200, applications.update(user, jobId, applicationId, data));
        }
        return send(response, 404, { error: "Unknown job board operation." });
      } finally { pending -= 1; }
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof JobError) return send(response, error.status, { error: error.message });
      return send(response, 503, { error: "Job Board could not complete the request." });
    }
  });
  server.maxConnections = 64;
  server.once("close", () => applications.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createJobBoardServer({
    cmsOrigin: process.env.JOB_BOARD_CMS_ORIGIN ?? "http://127.0.0.1:4200", publicOrigin: process.env.JOB_BOARD_PUBLIC_ORIGIN,
    statusBearer: process.env.JOB_BOARD_STATUS_BEARER, databasePath: process.env.JOB_BOARD_DATABASE_PATH,
    retentionDays: Number(process.env.JOB_BOARD_RETENTION_DAYS ?? "90"), noticeVersion: process.env.JOB_BOARD_NOTICE_VERSION,
    noticeText: process.env.JOB_BOARD_NOTICE,
  });
  const host = process.env.JOB_BOARD_HOST ?? "127.0.0.1";
  server.listen(Number(process.env.JOB_BOARD_PORT ?? 4337), host, () => console.log("Job Board listening on " + host + ":" + server.address().port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}
