import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { cleanText, uuidPattern } from "./model.mjs";

const pathPattern = /^\/portal\/projects\/([a-z0-9][a-z0-9-]{1,63})(?:\/(messages|updates|files\/([a-z0-9][a-z0-9-]{1,63})))?$/u;
const nativeSession = /^cms_session_[a-f0-9]{64}$/u;
const maxForm = 48 * 1024;
const maxAttachment = 8 * 1024 * 1024;
const styles = readFileSync(new URL("workspace.css", import.meta.url));
const timestamp = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

class WorkspaceError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function trustedOrigin(value) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (value !== url.origin || (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) {
    throw new TypeError("Use an HTTPS origin or loopback HTTP without a path");
  }
  return value;
}
function escape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
function layout(title, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Client Portal</title>
    <link rel="stylesheet" href="/portal/workspace.css"></head>
    <body><a class="skip" href="#main">Skip to content</a><header><a href="/portal">Client Portal</a></header>
    <main id="main"><h1>${escape(title)}</h1>${content}</main></body></html>`;
}
function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Vary": "Cookie",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...headers,
  });
  response.end(body);
}
async function bytes(stream, maximum, status) {
  const chunks = [];
  let length = 0;
  for await (const chunk of (stream.iterator?.({ destroyOnReturn: false }) ?? stream)) {
    length += chunk.byteLength;
    if (length > maximum) throw new WorkspaceError(status, "The response or submission exceeds its size limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function submission(request, updates) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    throw new WorkspaceError(415, "Use the portal form to submit a response.");
  }
  const body = await bytes(request, maxForm, 413);
  let encoded;
  try {
    encoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
    // URLSearchParams replaces malformed escapes and UTF-8. Validate before it decodes the fields.
    decodeURIComponent(encoded);
  } catch {
    throw new WorkspaceError(400, "Use valid UTF-8 text in the portal form.");
  }
  const fields = new URLSearchParams(encoded);
  const names = updates ? ["request_id", "title", "body"] : ["request_id", "body"];
  if ([...fields].length !== names.length || names.some(name => fields.getAll(name).length !== 1) ||
      !uuidPattern.test(fields.get("request_id") ?? "") || !cleanText(fields.get("body"), 2000) ||
      (updates && !cleanText(fields.get("title"), 100))) {
    throw new WorkspaceError(400, "Check the required fields and submit again.");
  }
  return Object.fromEntries(fields);
}
function cursor(query, name) {
  const values = query.getAll(name);
  if (values.length > 1 || (values.length && !/^[1-9]\d{0,15}$/u.test(values[0]))) {
    throw new WorkspaceError(400, "Invalid page cursor.");
  }
  return values[0];
}
function projectList(items) {
  if (!items.length) return "<p>No projects are assigned to this account.</p>";
  return '<ul class="projects">' + items.map(project => `<li><p class="account">${escape(project.account.name)}</p>
    <h2><a href="/portal/projects/${escape(project.id)}">${escape(project.title)}</a></h2>
    <p>${escape(project.description)}</p></li>`).join("") + "</ul>";
}
function timeline(projectUrl, section, page, query) {
  const records = page.items.map(item => {
    const date = new Date(item.created_at);
    const when = Number.isFinite(date.valueOf())
      ? `<time datetime="${date.toISOString()}">${escape(timestamp.format(date))} UTC</time>` : "";
    const title = item.title ? `<h3>${escape(item.title)}</h3>` : "";
    const author = item.role === "staff" ? "Project staff" : "Client";
    return `<li>${title}<p class="meta">${author} ${when}</p><p class="body">${escape(item.body)}</p></li>`;
  }).join("");
  const parameters = new URLSearchParams(query);
  if (page.next_before) parameters.set("before_" + section, String(page.next_before));
  const older = page.next_before
    ? `<p><a href="${projectUrl}?${escape(parameters.toString())}#${section}">Older ${section}</a></p>` : "";
  return (records ? `<ol class="timeline">${records}</ol>` : `<p>No ${section} yet.</p>`) + older;
}
function form(projectUrl, section) {
  const updates = section === "updates";
  const label = updates ? "Post update" : "Send message";
  const title = updates ? '<label>Update title <input name="title" required maxlength="100"></label>' : "";
  return `<form method="post" action="${projectUrl}/${section}">
    <input type="hidden" name="request_id" value="${randomUUID()}">${title}
    <label>${updates ? "Update" : "Message"} <textarea name="body" required maxlength="2000" rows="4"></textarea></label>
    <button>${label}</button></form>`;
}
function projectPage(project, messages, updates, query) {
  const url = "/portal/projects/" + escape(project.id);
  const files = project.files.length ? '<ul class="files">' + project.files.map(file =>
    `<li><a href="${url}/files/${escape(file.key)}">${escape(file.label)}</a>
    <span>${escape(new Intl.NumberFormat("en").format(file.bytes))} bytes</span></li>`).join("") + "</ul>" : "<p>No files assigned.</p>";
  return `<p class="account">${escape(project.account.name)} · ${project.role === "staff" ? "Project staff" : "Client"}</p>
    <p class="description">${escape(project.description)}</p><div class="columns"><section aria-labelledby="updates">
      <h2 id="updates" tabindex="-1">Project updates</h2>${timeline(url, "updates", updates, query)}
      ${project.role === "staff" ? form(url, "updates") : ""}</section>
    <section aria-labelledby="files"><h2 id="files">Project files</h2>${files}</section></div>
    <section aria-labelledby="messages"><h2 id="messages" tabindex="-1">Messages</h2>${timeline(url, "messages", messages, query)}
      ${form(url, "messages")}</section>`;
}

export function createPortalWorkspace({ siteOrigin, portalOrigin, resolveSession, fetcher = fetch }) {
  const site = trustedOrigin(siteOrigin);
  const portal = trustedOrigin(portalOrigin);
  if (typeof resolveSession !== "function") throw new TypeError("Provide the existing host's CMS session resolver");

  async function upstream(path, token, { payload, method = payload ? "POST" : "GET" } = {}) {
    const response = await fetcher(portal + path, {
      method, redirect: "error", credentials: "omit", signal: AbortSignal.timeout(8000),
      headers: { Authorization: "Bearer " + token,
        ...(payload && { "Content-Type": "application/json" }) },
      ...(payload && { body: JSON.stringify(payload) }),
    });
    if (response.ok) return response;
    void response.body?.cancel().catch(() => {});
    const messages = {
      400: "Check the submitted fields.", 401: "Sign in through this site to access Client Portal.",
      403: "Your project role cannot make this change.", 404: "This portal resource is unavailable.",
      409: "This submission no longer matches the original request.",
    };
    throw new WorkspaceError(messages[response.status] ? response.status : 503,
      messages[response.status] ?? "Client Portal is temporarily unavailable.");
  }
  async function json(path, token) {
    const response = await upstream(path, token);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await bytes(response.body, 2 * 1024 * 1024, 503)));
  }

  return async function portalWorkspace(request, response) {
    if (!/^\/portal(?:\/|\?|$)/u.test(request.url ?? "")) return false;
    try {
      if (request.url.length > 1024) throw new WorkspaceError(400, "This portal address is too long.");
      const url = new URL(request.url, site);
      if (url.pathname === "/portal/workspace.css" && request.method === "GET") {
        send(response, 200, styles, { "Content-Type": "text/css; charset=utf-8" });
        return true;
      }
      const found = pathPattern.exec(url.pathname);
      const [, id, section, file] = found ?? [];
      if (!found && !["/portal", "/portal/"].includes(url.pathname)) throw new WorkspaceError(404, "This portal resource is unavailable.");
      const posting = request.method === "POST" && (section === "messages" || section === "updates");
      if (!posting && !["GET", "HEAD"].includes(request.method)) throw new WorkspaceError(405, "This action is unavailable.");
      if (posting && request.headers.origin !== site) throw new WorkspaceError(403, "Open this form from the client portal.");
      const token = await resolveSession(request);
      if (typeof token !== "string" || !nativeSession.test(token)) {
        throw new WorkspaceError(401, "Sign in through this site to access Client Portal.");
      }
      if (request.method === "HEAD" && !file) throw new WorkspaceError(405, "Open this portal page with GET.");
      if (url.search && (!id || section || [...url.searchParams.keys()].some(key => !["before_messages", "before_updates"].includes(key)))) {
        throw new WorkspaceError(400, "This portal address has unsupported parameters.");
      }
      const project = id ? "/v1/projects/" + id : "/v1/projects";
      if (posting) {
        const payload = await submission(request, section === "updates");
        const result = await upstream(project + "/" + section, token, { payload });
        void result.body?.cancel().catch(() => {});
        send(response, 303, "", { Location: "/portal/projects/" + id + "#" + section });
      } else if (file) {
        const attachment = await upstream(project + "/files/" + file, token, { method: request.method });
        const name = attachment.headers.get("content-disposition");
        if (!/^attachment; filename="[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.[a-z0-9]{2,4}"$/u.test(name ?? "")) {
          void attachment.body?.cancel().catch(() => {});
          throw new WorkspaceError(503, "This file could not be verified.");
        }
        if (request.method === "HEAD") void attachment.body?.cancel().catch(() => {});
        const content = request.method === "HEAD" ? undefined : await bytes(attachment.body, maxAttachment, 503);
        send(response, 200, content, { "Content-Type": "application/octet-stream", "Content-Disposition": name });
      } else if (!id) {
        const listing = await json(project, token);
        send(response, 200, layout("Your projects", projectList(listing.items)));
      } else if (!section) {
        const messageCursor = cursor(url.searchParams, "before_messages");
        const updateCursor = cursor(url.searchParams, "before_updates");
        const item = await json(project, token);
        const [messages, updates] = await Promise.all([
          json(project + "/messages" + (messageCursor ? "?before=" + messageCursor : ""), token),
          json(project + "/updates" + (updateCursor ? "?before=" + updateCursor : ""), token),
        ]);
        send(response, 200, layout(item.title, projectPage(item, messages, updates, url.searchParams)));
      } else {
        throw new WorkspaceError(404, "This portal resource is unavailable.");
      }
    } catch (error) {
      const status = error instanceof WorkspaceError ? error.status : 503;
      const detail = error instanceof WorkspaceError ? error.message : "Client Portal is temporarily unavailable.";
      send(response, status, layout("Client Portal", "<p>" + escape(detail) + "</p>"),
        status === 413 ? { Connection: "close" } : undefined);
    }
    return true;
  };
}
