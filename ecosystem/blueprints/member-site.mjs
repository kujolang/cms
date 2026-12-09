import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSiteGateway } from "./site-gateway.mjs";

export class SiteError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const key = /^[a-z][a-z0-9_-]{1,63}$/u;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const cmsToken = /^cms_session_[a-f0-9]{64}$/u;
const secret = /^[A-Za-z0-9_-]{32,128}$/u;
const lifetime = 30 * 60 * 1000;
const html = "text/html; charset=utf-8";
const closed = new Set(["canceled", "incomplete_expired", "checkout_expired"]);
const staticRoutes = new Set(["/member/join", "/member/sign-in", "/member/account", "/member/discussion",
  "/member/profile", "/member/start", "/member/cancel", "/member/sign-out", "/checkout/return"]);
const purchaseRoutes = new Set(["/cart", "/checkout", "/checkout/quote", "/checkout/order", "/checkout/orders", "/assets/checkout-browser.mjs"]);
export const escape = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function origin(value) {
  const url = new URL(value);
  if (value !== url.origin || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new Error("Configure HTTPS origins or HTTP loopback origins for fixtures");
  }
  return url.origin;
}

// This reference preserves the original Checkout UUID and anchors all later
// generations for the site's verified CMS subject and fixed plan.
export function billingReference(referenceSecret, subject, plan, operation = "join") {
  const bytes = createHmac("sha256", referenceSecret).update(JSON.stringify([operation, subject, plan])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const value = bytes.toString("hex");
  return [value.slice(0, 8), value.slice(8, 12), value.slice(12, 16), value.slice(16, 20), value.slice(20)].join("-");
}

function page(title, content, catalogue, catalogueLabel) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    "<title>" + escape(title) + "</title></head><body><header><nav><a href=\"/\">Home</a> · " +
    '<a href="' + catalogue + '">' + catalogueLabel + '</a> · <a href="/member/account">Member account</a></nav></header><main><h1>' +
    escape(title) + "</h1>" + content + "</main></body></html>";
}

export function send(response, status, body = "", headers = {}) {
  response.writeHead(status, { "Content-Type": html, "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ...(status === 413 && { Connection: "close" }), ...headers }).end(body);
}

function button(path, text, generation) {
  const field = generation === undefined ? "" : '<input type="hidden" name="generation" value="' + generation + '">';
  return '<form action="' + path + '" method="post">' + field + '<button>' + text + "</button></form>";
}

function signIn(name) {
  return '<p>Continue with an active CMS session issued for ' + escape(name) + '.</p>' +
    '<form action="/member/sign-in" method="post"><label>CMS session <input name="session" type="password" autocomplete="off" required maxlength="76">' +
    "</label><button>Continue</button></form>";
}

async function bytes(stream, limit) {
  const chunks = [];
  let size = 0;
  if (!stream) return "";
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new SiteError(413, "Request or response exceeds the member site limit.");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

export async function form(request, limit = 2048) {
  if (request.headers["content-type"]?.split(";", 1)[0] !== "application/x-www-form-urlencoded") {
    throw new SiteError(415, "Submit the member site form.");
  }
  if (Number(request.headers["content-length"]) > limit) throw new SiteError(413, "Request is too large.");
  return new URLSearchParams(await bytes(request.iterator({ destroyOnReturn: false }), limit));
}

async function communityFields(request, required, optional = []) {
  const fields = await form(request, 20 * 1024);
  if (required.some(name => !fields.has(name)) || new Set(fields.keys()).size !== fields.size ||
      [...fields.keys()].some(name => !required.includes(name) && !optional.includes(name))) {
    throw new SiteError(400, "Submit the current community form.");
  }
  return Object.fromEntries(fields);
}

export async function upstream(base, path, { token, credential, body, missing = false } = {}) {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET", redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { Accept: "application/json", ...(token && { "X-CMS-Session": token }),
      ...(credential && { Authorization: "Bearer " + credential }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404 && missing) return null;
    if ([400, 401, 403, 404, 409, 422, 429].includes(response.status)) {
      const message = [400, 409, 422].includes(response.status) ? "The member request could not be completed." :
        response.status === 429 ? "Too many requests. Try again later." : "Member access is unavailable.";
      throw new SiteError(response.status, message);
    }
    throw new SiteError(503, "The member service is temporarily unavailable.");
  }
  return JSON.parse(await bytes(response.body, 1024 * 1024));
}

function hostedCheckout(value) {
  try {
    const url = new URL(value);
    if (url.origin === "https://checkout.stripe.com" && !url.username && !url.password &&
        /^\/c\/pay\/cs_test_[A-Za-z0-9_]{6,160}$/u.test(url.pathname) && !url.search && url.href.length <= 2400) return url.href;
  } catch {}
  throw new SiteError(503, "The hosted test checkout could not be verified.");
}

export function createMemberSite({ siteOrigin, cmsOrigin, theme, memberships, community, subscriptions,
  subscriptionBearer, referenceSecret, plan, tier, group, planLabel, learning, checkout }) {
  const site = origin(siteOrigin);
  const cms = origin(cmsOrigin);
  const membership = origin(memberships);
  const discussion = learning ? null : origin(community);
  const billing = origin(subscriptions);
  if (!secret.test(subscriptionBearer ?? "") || !secret.test(referenceSecret ?? "") || subscriptionBearer === referenceSecret ||
      !key.test(plan ?? "") || !key.test(tier ?? "") || (learning ? typeof learning !== "function" : !key.test(group ?? "")) ||
      typeof planLabel !== "string" || !planLabel.trim() || planLabel.length > 120 ||
      (checkout !== undefined && (!learning || typeof checkout !== "function"))) {
    throw new Error("Configure a fixed plan and tier with distinct private credentials and a supported member area");
  }
  const host = new URL(site).host;
  const name = learning ? "Signal School" : "Commons Workshop";
  const catalogue = learning ? "/courses" : "/membership";
  const catalogueLabel = learning ? "Courses" : "Membership";
  const render = (title, content) => page(title, content, catalogue, catalogueLabel);
  const fallback = createSiteGateway({ siteOrigin: site, theme, routes: [] }).listeners("request")[0];
  const sessions = new Map();
  const tls = site.startsWith("https:");
  const cookie = (tls ? "__Secure-" : "") + (learning ? "kujo-signal-school" : "kujo-workshop");
  const cookieHeader = (value, age) => cookie + "=" + value + "; Path=" + (learning ? "/" : "/member") + "; Max-Age=" + age +
    "; HttpOnly; SameSite=Lax" + (tls ? "; Secure" : "");
  const currentKey = request => {
    const matching = String(request.headers.cookie ?? "").split(";").map(value => value.trim()).filter(value => value.startsWith(cookie + "="));
    const id = matching[0]?.slice(cookie.length + 1);
    return matching.length === 1 && /^[a-f0-9]{64}$/u.test(id ?? "") ? id : null;
  };

  async function cmsIdentity(token) {
    if (typeof token !== "string" || !cmsToken.test(token)) throw new SiteError(401, "An active CMS session is required.");
    const payload = await upstream(cms, "/v1/auth/me", { token });
    const user = payload?.data?.user;
    if (payload?.ok !== true || payload.data.authenticated !== true || !Number.isSafeInteger(user?.id) ||
        user.id < 1 || user.status !== "active") throw new SiteError(401, "An active CMS session is required.");
    return user;
  }
  async function signedIn(request) {
    const id = currentKey(request);
    const session = id && sessions.get(id);
    if (!session || session.expires <= Date.now()) {
      if (id) sessions.delete(id);
      throw new SiteError(401, "Continue with your CMS session first.");
    }
    return { token: session.token, user: await cmsIdentity(session.token) };
  }
  const purchase = checkout && checkout(async request => {
    try { return (await signedIn(request)).token; }
    catch (error) {
      if (error instanceof SiteError && error.status === 401) return null;
      throw error;
    }
  });
  async function activeBilling() {
    const registry = await upstream(cms, "/v1/extensions/catalog");
    if (!registry?.data?.plugins?.some(item => item.status === "active" && item.manifest?.key === "subscriptions")) {
      throw new SiteError(503, "Subscription checkout is unavailable.");
    }
  }
  async function account(token) {
    const value = await upstream(membership, "/v1/account", { credential: token });
    if (!Array.isArray(value.tiers)) throw new SiteError(503, "Membership status is unavailable.");
    return value;
  }
  function checkedBilling(user, anchor, record) {
    if (record && (record.subject !== user.id || record.plan !== plan || record.enrollment_id !== anchor ||
        !uuid.test(record.subscription_id ?? "") || !Number.isSafeInteger(record.generation) || record.generation < 1)) {
      throw new SiteError(503, "Membership billing details could not be verified.");
    }
    return record;
  }
  async function billingRecord(user) {
    const anchor = billingReference(referenceSecret, user.id, plan);
    return checkedBilling(user, anchor, await upstream(billing, "/v1/admin/enrollments/" + anchor,
      { credential: subscriptionBearer, missing: true }));
  }
  function checkoutGeneration(record) {
    return record ? record.generation + Number(closed.has(record.state)) : 1;
  }
  async function communityPage(request, response, token, path, thread) {
    const credential = token;
    const posting = request.method === "POST";
    if (path === "/member/profile") {
      if (posting) {
        const fields = await communityFields(request, ["name", "bio", "version"], ["shared"]);
        if (!/^\d{1,12}$/u.test(fields.version) || (fields.shared !== undefined && fields.shared !== "yes")) {
          throw new SiteError(400, "Open your current profile before saving it.");
        }
        await upstream(discussion, "/v1/profile", { credential, body: { name: fields.name, bio: fields.bio,
          shared: fields.shared === "yes", expected_version: Number(fields.version) } });
        return send(response, 303, "", { Location: path });
      }
      const profile = await upstream(discussion, "/v1/profile", { credential });
      return send(response, 200, render("Member profile",
        '<p>Shared profiles appear on your visible workshop posts.</p><form method="post">' +
        '<input type="hidden" name="version" value="' + escape(profile.version) + '">' +
        '<p><label>Profile name <input name="name" maxlength="120" value="' + escape(profile.name) + '"></label></p>' +
        '<p><label>Biography <textarea name="bio" maxlength="600">' + escape(profile.bio) + '</textarea></label></p>' +
        '<p><label><input type="checkbox" name="shared" value="yes"' + (profile.shared ? " checked" : "") +
        '> Share with eligible members</label></p><button>Save profile</button></form>'));
    }
    if (thread) {
      if (!uuid.test(thread)) throw new SiteError(404, "Discussion was not found.");
      const discussionApi = "/v1/threads/" + thread;
      const value = await upstream(discussion, discussionApi, { credential });
      if (value.thread?.group !== group || !Array.isArray(value.posts)) throw new SiteError(404, "Discussion was not found.");
      if (posting) {
        const body = await communityFields(request, ["body"]);
        await upstream(discussion, discussionApi + "/replies", { credential, body });
        return send(response, 303, "", { Location: path });
      }
      const posts = value.posts.map(item => "<article><h2>" + escape(item.profile?.name ?? item.author) + "</h2>" +
        (item.profile?.bio ? "<p>" + escape(item.profile.bio) + "</p>" : "") + "<p>" + escape(item.body) + "</p></article>").join("");
      const reply = value.thread.locked ? "<p>This discussion is closed to replies.</p>" :
        '<form method="post"><label>Reply <textarea name="body" required maxlength="1200"></textarea></label><button>Post reply</button></form>';
      return send(response, 200, render(value.thread.title, '<p><a href="/member/discussion">All discussions</a></p>' + posts + reply));
    }
    const listing = "/v1/groups/" + group + "/threads";
    if (posting) {
      const body = await communityFields(request, ["title", "body"]);
      const entry = await upstream(discussion, listing, { credential, body });
      if (!uuid.test(entry.id)) throw new SiteError(503, "Discussion was not confirmed.");
      return send(response, 303, "", { Location: path + "/" + entry.id });
    }
    const value = await upstream(discussion, listing, { credential });
    if (!Array.isArray(value.threads)) throw new SiteError(503, "Discussion list is unavailable.");
    const links = value.threads.filter(item => uuid.test(item.id)).map(item => '<li><a href="/member/discussion/' +
      item.id + '">' + escape(item.title) + "</a></li>").join("");
    const create = '<h2>Start a discussion</h2><form method="post"><p><label>Title <input name="title" required maxlength="180"></label></p>' +
      '<p><label>Message <textarea name="body" required maxlength="1200"></textarea></label></p><button>Post discussion</button></form>';
    return send(response, 200, render("Private workshop discussion", (links ? "<ul>" + links + "</ul>" : "<p>No discussions yet.</p>") + create));
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (request, response) => {
    try {
      const { url, method, headers } = request;
      if (!url?.startsWith("/") || url.startsWith("//") || /[\\\u0000-\u0020]/u.test(url) || url.length > 4000) {
        throw new SiteError(400, "Invalid member site path.");
      }
      const target = new URL(url, site);
      const path = target.pathname;
      const thread = path.startsWith("/member/discussion/") ? path.slice("/member/discussion/".length) : null;
      const learningRoute = learning && (path === "/learn" || path.startsWith("/learn/"));
      const purchaseRoute = purchase && (purchaseRoutes.has(path) ||
        /^\/checkout\/orders\/[a-f0-9-]{36}$/u.test(path) || /^\/downloads\/[a-f0-9-]{36}\/[a-z0-9_-]{2,64}$/u.test(path));
      if (!staticRoutes.has(path) && !thread && !learningRoute && !purchaseRoute) return await fallback(request, response);
      if (headers.host !== host) throw new SiteError(421, "Use the configured member site.");
      if (method === "POST" && headers.origin !== site) throw new SiteError(403, "Submit from the configured member site.");
      if (purchaseRoute) return await purchase(request, response);
      if (learningRoute) {
        const { token } = await signedIn(request);
        const entitled = async () => (await account(token)).tiers.some(item => item.key === tier);
        return await learning({ request, response, path, token, entitled, render });
      }
      const communityRoute = thread || path === "/member/discussion" || path === "/member/profile";
      if (communityRoute) {
        if (learning) throw new SiteError(404, "Community page was not found.");
        if (!["GET", "POST"].includes(method)) throw new SiteError(405, "Unknown community action.");
        const { token } = await signedIn(request);
        return await communityPage(request, response, token, path, thread);
      }
      if (method === "GET" && path === "/checkout/return") {
        return send(response, 200, render("Checkout returned", '<p>Membership updates after verified test payment.</p><a href="/member/account">Open member account</a>' +
          (purchase ? '<p><a href="/checkout/orders">View course materials orders</a></p>' : "")));
      }
      if (method === "GET" && path === "/member/sign-in") return send(response, 200, render("Continue to member account", signIn(name)));
      if (method === "POST" && path === "/member/sign-in") {
        const input = await form(request);
        if (input.size !== 1 || !input.has("session")) throw new SiteError(400, "Supply one CMS session.");
        const token = input.get("session");
        await cmsIdentity(token);
        const now = Date.now();
        for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
        if (sessions.size >= 1024) throw new SiteError(503, "Member sign-in is temporarily at capacity.");
        sessions.delete(currentKey(request));
        const id = randomBytes(32).toString("hex");
        sessions.set(id, { token, expires: now + lifetime });
        return send(response, 303, "", { Location: "/member/account", "Set-Cookie": cookieHeader(id, lifetime / 1000) });
      }
      if (method === "POST" && path === "/member/sign-out") {
        sessions.delete(currentKey(request));
        return send(response, 303, "", { Location: catalogue, "Set-Cookie": cookieHeader("", 0) });
      }
      if (method === "GET" && path === "/member/join") {
        const session = sessions.get(currentKey(request));
        let action = '<p><a href="/member/sign-in">Continue with your CMS session</a> to start test checkout.</p>';
        if (session?.expires > Date.now()) {
          const { user } = await signedIn(request);
          const record = await billingRecord(user);
          action = button("/member/start", "Continue to test checkout", checkoutGeneration(record));
        }
        return send(response, 200, render("Join " + name, "<p>" + escape(planLabel) + "</p>" + action));
      }
      const checkout = method === "POST" && path === "/member/start";
      const cancel = method === "POST" && path === "/member/cancel";
      const view = method === "GET" && path === "/member/account";
      if (!checkout && !cancel && !view) throw new SiteError(405, "Unknown member site action.");
      const { token, user } = await signedIn(request);
      if (checkout || cancel) {
        const fields = await form(request);
        if (fields.size && (fields.size !== 1 || !fields.has("generation"))) {
          throw new SiteError(400, "The join plan and member are selected by the site.");
        }
        await activeBilling();
        const anchor = billingReference(referenceSecret, user.id, plan);
        const record = await billingRecord(user);
        if (checkout) {
          if ((await account(token)).tiers.some(item => item.key === tier)) return send(response, 303, "", { Location: "/member/account" });
          const generation = checkoutGeneration(record);
          if (fields.get("generation") !== String(generation)) {
            throw new SiteError(409, "Open the current join page before starting checkout.");
          }
          const result = checkedBilling(user, anchor, await upstream(billing, "/v1/admin/enrollments/" + anchor + "/checkout", {
            credential: subscriptionBearer, body: { subject: user.id, plan, generation },
          }));
          if (!result || result.generation !== generation) {
            throw new SiteError(503, "Membership checkout details could not be verified.");
          }
          if (result.checkout_url) return send(response, 303, "", { Location: hostedCheckout(result.checkout_url) });
          return send(response, 303, "", { Location: "/member/account" });
        }
        if (!record) throw new SiteError(404, "A site subscription was not found.");
        if (fields.get("generation") !== String(record.generation)) throw new SiteError(409, "Open the current member account before requesting cancellation.");
        await upstream(billing, "/v1/admin/subscriptions/" + record.subscription_id + "/cancel", {
          credential: subscriptionBearer, body: { request_id: billingReference(referenceSecret, user.id, plan, "cancel:" + record.subscription_id) },
        });
        return send(response, 303, "", { Location: "/member/account" });
      }
      if (view) {
        const state = await account(token);
        const record = await billingRecord(user);
        const access = state.tiers.some(item => item.key === tier);
        const start = '<p><a href="/member/join">' + (closed.has(record?.state) ? "Start a new membership" : "Join " + name) + '</a></p>';
        const privateLink = learning ? '<a href="/learn">Open learning workspace</a>' :
          '<a href="/member/discussion">Open the private discussion</a>';
        const current = access ? "<p>Membership access is active.</p><p>" + privateLink + "</p>" :
          "<p>No active membership access.</p>" + start;
        const billingState = record ? "<p>Subscription: " + escape(record.state) + ".</p>" +
          (closed.has(record.state) ? "" : record.cancel_at_period_end ? "<p>Cancellation is scheduled at the end of the paid period.</p>" :
            record.state === "active" ? button("/member/cancel", "Cancel at the end of the paid period", record.generation) : "") : "";
        return send(response, 200, render("Member account", "<p>Signed in as " + escape(user.display_name || user.username) + ".</p>" +
          current + billingState + (learning ? "" : '<p><a href="/member/profile">Edit member profile</a></p>') +
          button("/member/sign-out", "Sign out")));
      }
    } catch (error) {
      if (response.destroyed) return;
      const status = error instanceof SiteError ? error.status : 503;
      const message = error instanceof SiteError ? error.message : "The member site is temporarily unavailable.";
      return send(response, status, render(status === 401 ? "Sign in required" : "Member site", "<p>" + escape(message) + "</p>" +
        (status === 401 ? signIn(name) : '<p><a href="/member/account">Member account</a></p>')));
    }
  });
  server.maxConnections = 64;
  server.on("close", () => sessions.clear());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(config.port ?? 4383);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid member site port");
  const server = createMemberSite({ ...config, subscriptionBearer: process.env.B03_SUBSCRIPTION_BEARER,
    referenceSecret: process.env.B03_REFERENCE_SECRET });
  server.listen(port, "127.0.0.1", () => console.log("Member site listening on loopback port " + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
