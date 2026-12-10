function urlOrNull(value, base) {
  try { return new URL(value, base); }
  catch { return null; }
}

export async function track(event, {
  consent = false, page = globalThis.location?.href, referrer = globalThis.document?.referrer,
  policy = globalThis.navigator, endpoint = "/analytics/events", fetcher = fetch,
  paths = ["/"], campaigns = [], referrers = [], events,
} = {}) {
  if ((consent !== true && typeof consent !== "function") || policy?.globalPrivacyControl === true ||
      policy?.doNotTrack === "1" || !page) return false;
  if (events !== undefined && (!Array.isArray(events) || !events.includes(event))) return false;
  const url = urlOrNull(page);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) return false;
  const target = urlOrNull(endpoint, url.origin);
  if (!target || target.origin !== url.origin || target.username || target.password || target.search || target.hash) return false;
  if (!paths.includes(url.pathname)) return false;
  try {
    if ((typeof consent === "function" ? await consent() : consent) !== true) return false;
  } catch { return false; }
  const tags = url.searchParams.getAll("utm_campaign");
  const tag = tags.length === 1 ? tags[0] : "";
  const campaign = campaigns.includes(tag) ? tag : "";
  let source = "";
  try {
    const previous = new URL(referrer);
    if (["https:", "http:"].includes(previous.protocol) && previous.origin !== url.origin &&
        referrers.includes(previous.hostname)) source = previous.hostname;
  } catch { /* No external referrer. */ }
  const result = await fetcher(target, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, path: url.pathname, campaign, referrer: source }),
    credentials: "omit", keepalive: true, redirect: "error", referrerPolicy: "no-referrer",
  });
  return result.ok;
}
