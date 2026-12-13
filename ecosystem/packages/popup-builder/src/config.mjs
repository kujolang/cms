const keyPattern = /^[a-z0-9][a-z0-9-]{1,63}$/u;
const pathPattern = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/u;
const appearanceOptions = {
  palette: ["light", "sand", "ink"],
  placement: ["center", "bottom"],
  width: ["compact", "standard", "wide"],
};
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;

function record(value, allowed) {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Object.keys(value).every((key) => allowed.includes(key));
}
function text(value, count) {
  return typeof value === "string" && value.trim() && value.length <= count &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}
function timestamp(value) {
  if (typeof value !== "string" || !timePattern.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value.replace("Z", ".000Z") ? time : NaN;
}
export function safeLink(value) {
  if (typeof value !== "string" || value.length > 512 || /[\u0000-\u0020\u007f\\]/u.test(value)) return null;
  if (/^\/(?!\/)/u.test(value)) return value;
  if (!value.startsWith("https://")) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}
function cap(value) {
  if (!record(value, ["mode", "limit", "hours"])) return null;
  if (value.mode === "document" && Object.keys(value).length === 1) return { mode: "document" };
  if (value.mode === "rolling" && Number.isInteger(value.limit) && value.limit >= 1 && value.limit <= 10 &&
      Number.isInteger(value.hours) && value.hours >= 1 && value.hours <= 720) {
    return { mode: "rolling", limit: value.limit, hours: value.hours };
  }
  return null;
}

function routeList(value, minimum) {
  return Array.isArray(value) && value.length >= minimum && value.length <= 10 &&
    Array.from(value).every(route => record(route, ["path", "match"]) && typeof route.path === "string" &&
      route.path.length <= 120 && pathPattern.test(route.path) && ["exact", "prefix"].includes(route.match));
}

export function validatePromotions(input) {
  if (!Array.isArray(input) || input.length > 12) throw new Error("Configure up to 12 promotions");
  const seen = new Set();
  return Array.from(input, (item, index) => {
    const fail = () => { throw new Error("Invalid promotion at index " + index); };
    if (!record(item, ["id", "campaign", "title", "description", "routes", "trigger", "cap", "starts_at", "ends_at", "requires_consent", "link", "exclude", "priority", "appearance"])) fail();
    if (typeof item.id !== "string" || !keyPattern.test(item.id) || seen.has(item.id) ||
        typeof item.campaign !== "string" || !keyPattern.test(item.campaign) ||
        !text(item.title, 100) || !text(item.description, 600) || typeof item.requires_consent !== "boolean") fail();
    const { routes, trigger } = item;
    if (!routeList(routes, 1) || (item.exclude !== undefined && !routeList(item.exclude, 0)) ||
        (item.priority !== undefined && (!Number.isInteger(item.priority) || item.priority < 0 || item.priority > 100))) fail();
    if (!record(trigger, ["type", "milliseconds"]) || !["button", "delay"].includes(trigger.type) ||
        (trigger.type === "button" && Object.keys(trigger).length !== 1) ||
        (trigger.type === "delay" && (!Number.isInteger(trigger.milliseconds) || trigger.milliseconds < 1500 || trigger.milliseconds > 60000))) fail();
    const start = timestamp(item.starts_at), end = timestamp(item.ends_at), frequency = cap(item.cap);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !frequency) fail();
    const result = {
      id: item.id, campaign: item.campaign, title: item.title.trim(), description: item.description.trim(),
      routes: routes.map(({ path, match }) => ({ path, match })), trigger: { ...trigger }, cap: frequency,
      starts_at: item.starts_at, ends_at: item.ends_at, requires_consent: item.requires_consent,
    };
    if (item.exclude !== undefined) result.exclude = item.exclude.map(({ path, match }) => ({ path, match }));
    if (item.priority !== undefined) result.priority = item.priority;
    if (Object.hasOwn(item, "link")) {
      if (!record(item.link, ["label", "href"]) || !text(item.link.label, 80) || !safeLink(item.link.href)) fail();
      result.link = { label: item.link.label.trim(), href: safeLink(item.link.href) };
    }
    if (Object.hasOwn(item, "appearance")) {
      if (!record(item.appearance, Object.keys(appearanceOptions))) fail();
      for (const [key, value] of Object.entries(item.appearance)) {
        if (!appearanceOptions[key].includes(value)) fail();
      }
      if (Object.keys(item.appearance).length) result.appearance = { ...item.appearance };
    }
    seen.add(item.id);
    return result;
  }).sort((first, second) => (second.priority ?? 0) - (first.priority ?? 0));
}

function matchPath(routes, path) {
  return routes.some(route => path === route.path ||
    (route.match === "prefix" && path.startsWith(route.path === "/" ? "/" : route.path + "/")));
}

export function promotionStatus(promotion, pathname, now) {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (!matchPath(promotion.routes, path)) return "route_mismatch";
  if (promotion.exclude && matchPath(promotion.exclude, path)) return "excluded";
  if (!Number.isFinite(now) || now < Date.parse(promotion.starts_at)) return "not_started";
  if (now >= Date.parse(promotion.ends_at)) return "expired";
  return "eligible";
}

export function targets(promotion, pathname, now = Date.now()) {
  return promotionStatus(promotion, pathname, now) === "eligible";
}

export function delayFitsWindow(promotion, now) {
  return now + promotion.trigger.milliseconds < Date.parse(promotion.ends_at);
}

export function previewPromotions(input, pathname, at, { explain = false } = {}) {
  const path = typeof pathname === "string" && pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const now = timestamp(at);
  if (typeof path !== "string" || path.length > 120 || !pathPattern.test(path) || !Number.isFinite(now)) {
    throw new Error("Supply a site pathname and a UTC instant in YYYY-MM-DDTHH:MM:SSZ format");
  }
  return validatePromotions(input).flatMap(promotion => {
    const { id, campaign, trigger, cap, requires_consent } = promotion;
    const status = promotionStatus(promotion, pathname, now);
    if (!explain && status !== "eligible") return [];
    return [{ id, campaign, trigger, cap, requires_consent: requires_consent || cap.mode === "rolling",
      ...(explain && { status, priority: promotion.priority ?? 0, ...(promotion.appearance && { appearance: promotion.appearance }),
        ...(trigger.type === "delay" && { delay_fits_window: status === "eligible" && delayFitsWindow(promotion, now) }) }),
    }];
  });
}
