import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSiteGateway } from "./site-gateway.mjs";

const submission = "/v1/forms/software-demo/submissions";
const duration = 15 * 60;
const key = /^[a-z0-9][a-z0-9_-]{0,39}$/u;

function origin(value) {
  const url = new URL(value);
  if (url.origin !== value || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new Error("Configure trusted site origins");
  }
  return value;
}

async function limited(stream, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

const consentPath = "/analytics/consent";
const consentForm = '<aside class="width"><form action="' + consentPath + '" method="post">' +
  '<p>Allow anonymous measurement of this campaign visit and any demo request you send.</p>' +
  '<button type="submit" name="measurement" value="allow">Allow campaign measurement</button></form></aside>';

export function createSoftwareCompanySite({ siteOrigin, theme, forms, analytics, campaign, attributionSecret }) {
  const site = origin(siteOrigin);
  const frontend = origin(theme);
  const form = origin(forms);
  const metrics = origin(analytics);
  if (!campaign || typeof campaign.key !== "string" || !key.test(campaign.key) ||
      typeof campaign.landing !== "string" || !/^\/page\/[a-z0-9][a-z0-9_-]{1,127}$/u.test(campaign.landing) ||
      typeof campaign.conversion_event !== "string" || !key.test(campaign.conversion_event) || campaign.conversion_event === "page_view" ||
      typeof attributionSecret !== "string" || attributionSecret.length < 32) {
    throw new Error("Configure an approved campaign and a dedicated attribution secret");
  }
  const fallback = createSiteGateway({ siteOrigin: site, theme: frontend, routes: [
    { path: "/forms/software-demo", targetPath: "/forms/software-demo", service: form, methods: ["GET", "HEAD"] },
    { path: "/v1/forms/software-demo", targetPath: "/v1/forms/software-demo", service: form, methods: ["GET"] },
    ...["forms.css", "forms.mjs", "form.mjs"].map(file => ({
      path: "/assets/" + file, targetPath: "/assets/" + file, service: form, methods: ["GET", "HEAD"],
    })),
  ] }).listeners("request")[0];

  const mac = timestamp => createHmac("sha256", attributionSecret)
    .update(JSON.stringify([site, campaign.key, campaign.landing, timestamp])).digest();
  const cookie = (value, age) => "kujo_campaign=" + value + "; Path=" + submission +
    "; Max-Age=" + age + "; HttpOnly; SameSite=Lax" + (site.startsWith("https:") ? "; Secure" : "");
  const now = () => Math.floor(Date.now() / 1000);
  function attributed(header = "") {
    const item = header.split(";").find(item => item.trimStart().startsWith("kujo_campaign="))?.trim();
    const match = item && /^kujo_campaign=(\d{10})\.([0-9a-f]{64})$/u.exec(item);
    if (!match) return false;
    const timestamp = Number(match[1]);
    return timestamp <= now() && now() - timestamp <= duration && timingSafeEqual(mac(timestamp), Buffer.from(match[2], "hex"));
  }
  async function track(event) {
    try {
      const result = await fetch(metrics + "/v1/events", {
        method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(1200),
        headers: { Origin: site, "Content-Type": "application/json" },
        body: JSON.stringify({ path: campaign.landing, event, campaign: campaign.key }),
      });
      await result.body?.cancel();
    } catch { /* Metrics availability does not interrupt the visitor's request. */ }
  }
  const error = (res, status, message) => res.writeHead(status, {
    "Content-Type": "application/json", "Cache-Control": "no-store",
  }).end(JSON.stringify({ error: message }));
  const server = createServer({ requestTimeout: 7000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    const raw = req.url ?? "";
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.length > 4096 || /[\\\u0000-\u0020]/u.test(raw)) return error(res, 400, "Invalid site path");
    const url = new URL(raw, site);
    const entry = req.method === "GET" && url.pathname === campaign.landing && url.searchParams.get("utm_campaign") === campaign.key;
    const conversion = req.method === "POST" && url.pathname === submission;
    const consent = req.method === "POST" && url.pathname === consentPath;
    if (!entry && !conversion && !consent) return fallback(req, res);
    try {
      const optedOut = req.headers.dnt === "1" || req.headers["sec-gpc"] === "1";
      if (consent) {
        if (req.headers.origin !== site) return error(res, 403, "Submit from the configured site");
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
          return error(res, 415, "Unsupported consent encoding");
        }
        const rawConsent = await limited(req.iterator({ destroyOnReturn: false }), 256);
        const choice = rawConsent && new URLSearchParams(rawConsent.toString("utf8"));
        if (!choice || choice.size !== 1 || choice.get("measurement") !== "allow") {
          return error(res, 400, "Select the campaign measurement option");
        }
        const approved = { "Cache-Control": "no-store", Location: campaign.landing };
        if (!optedOut) {
          const timestamp = now();
          approved["Set-Cookie"] = cookie(timestamp + "." + mac(timestamp).toString("hex"), duration);
          await track("page_view");
        }
        return res.writeHead(303, approved).end();
      }
      let body;
      let contentType;
      let eligible = false;
      if (conversion) {
        if (req.headers.origin !== site) return error(res, 403, "Submit from the configured site");
        contentType = req.headers["content-type"];
        if (contentType?.split(";")[0].trim().toLowerCase() !== "application/json") return error(res, 415, "Unsupported form encoding");
        body = await limited(req.iterator({ destroyOnReturn: false }), 32 * 1024);
        if (!body) return error(res, 413, "Submission is too large");
        if (!optedOut && attributed(req.headers.cookie)) {
          try { eligible = JSON.parse(body)?.website === ""; } catch { /* Forms Builder validates the request. */ }
        }
      }
      const target = conversion ? form + submission : frontend + campaign.landing;
      const received = await fetch(target, {
        method: req.method, redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(6000),
        ...(body && { headers: { Origin: site, "Content-Type": contentType }, body }),
      });
      if (received.status >= 300 && received.status < 400) {
        await received.body?.cancel();
        return error(res, 502, "Upstream redirect is unavailable");
      }
      let bytes = await limited(received.body ?? [], conversion ? 64 * 1024 : 5 * 1024 * 1024);
      if (!bytes) return error(res, 502, "Site response exceeds the gateway limit");
      const outgoing = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
      for (const header of ["content-type", "content-security-policy", "referrer-policy", "x-frame-options", "permissions-policy", "content-language", "retry-after"]) {
        const value = received.headers.get(header);
        if (value) outgoing[header] = value;
      }
      if (entry && !optedOut && received.status === 200 && outgoing["content-type"]?.startsWith("text/html")) {
        const markup = bytes.toString("utf8");
        const end = markup.lastIndexOf("</body>");
        if (end !== -1) bytes = Buffer.from(markup.slice(0, end) + consentForm + markup.slice(end));
      }
      if (eligible && received.status === 202) {
        outgoing["Set-Cookie"] = cookie("", 0);
        await track(campaign.conversion_event);
      }
      res.writeHead(received.status, outgoing).end(bytes);
    } catch {
      if (!res.destroyed) return error(res, 502, "Site service unavailable");
    }
  });
  server.maxConnections = 64;
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(config.port ?? 4387);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid software site port");
  const server = createSoftwareCompanySite({ ...config, attributionSecret: process.env.SOFTWARE_ATTRIBUTION_SECRET });
  server.listen(port, "127.0.0.1", () => console.log("Software company site listening on 127.0.0.1:" + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
