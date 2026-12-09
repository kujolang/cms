import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

export function createFeature({ name, profile, env, html, json }) {
  const hasBrowser = profile === "browser-plugin" || profile === "hybrid-plugin";
  const browserSource = hasBrowser ? readFileSync(new URL("./browser.mjs", import.meta.url), "utf8") : "";
  const webhook = profile === "webhook-plugin";
  const hasStatus = profile === "hybrid-plugin" || profile === "agent-plugin";
  const recent = new Map();
  const equal = (left, right) => timingSafeEqual(
    createHash("sha256").update(left).digest(), createHash("sha256").update(right).digest(),
  );

  async function receive(req, res) {
    const key = env.EXTENSION_HOOK_SECRET;
    if ((key?.length ?? 0) < 32 || req.headers.origin) return json(res, 401, { accepted: false });
    const parts = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 16_384) return json(res, 413, { accepted: false });
      parts.push(chunk);
    }
    const bytes = Buffer.concat(parts);
    const expected = "sha256=" + createHash("sha256").update(bytes).update(".").update(key).digest("hex");
    if (!equal(req.headers["x-cms-webhook-signature"] ?? "", expected)) return json(res, 401, { accepted: false });
    let event;
    try { event = JSON.parse(bytes); } catch { return json(res, 400, { accepted: false }); }
    const id = event?.event_id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{8,128}$/u.test(id) || event.event_type !== "entry.published" ||
        event.event_type !== req.headers["x-cms-webhook-event"] || id !== req.headers["x-cms-webhook-id"] ||
        event.resource !== "entry" || event.action !== "published") return json(res, 400, { accepted: false });
    const digest = createHash("sha256").update(bytes).digest("hex");
    const seen = recent.get(id);
    if (seen) return json(res, seen === digest ? 200 : 409, { accepted: seen === digest, duplicate: seen === digest });
    if (recent.size === 1000) recent.delete(recent.keys().next().value);
    recent.set(id, digest);
    return json(res, 202, { accepted: true, duplicate: false });
  }

  return async (req, res, url) => {
    if (hasBrowser && req.method === "GET" && url.pathname === "/") {
      html(res, name, '<h1>Browser extension preview</h1><button type="button" data-toggle aria-controls="example-details">Toggle details</button><p id="example-details" data-details hidden>Extension content</p><script type="module" src="/preview.mjs"></script>');
      return true;
    }
    if (hasBrowser && req.method === "GET" && ["/browser.mjs", "/preview.mjs"].includes(url.pathname)) {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(url.pathname === "/browser.mjs" ?
        browserSource : 'import { mount } from "/browser.mjs"; mount(document);');
      return true;
    }
    if (hasStatus && req.method === "GET" && url.pathname === "/v1/status") {
      const token = env.EXTENSION_RUNTIME_BEARER;
      if ((token?.length ?? 0) < 32 || !equal(req.headers.authorization ?? "", "Bearer " + token)) {
        json(res, 401, { error: "Runtime authorization required." });
      } else json(res, 200, { ready: true });
      return true;
    }
    if (webhook && req.method === "POST" && url.pathname === "/webhooks/cms") {
      await receive(req, res);
      return true;
    }
    return false;
  };
}
