import { delayFitsWindow, promotionStatus, targets, validatePromotions } from "./config.mjs";

const consentEvent = "kujo:promotional-consent";
const shown = new Set();
let activeMount;
let sequence = 0;
const maxPayload = 64 * 1024;

async function promotions(signal) {
  const response = await fetch("/popup/v1/promotions", { signal, credentials: "omit", redirect: "error", cache: "no-store" });
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    return [];
  }
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxPayload) return [];
      chunks.push(chunk);
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let json = "";
    for (const chunk of chunks) json += decoder.decode(chunk, { stream: true });
    json += decoder.decode();
    return validatePromotions(JSON.parse(json));
  } catch {
    return [];
  }
}

export async function mountPromotions({ hasConsent = () => false } = {}) {
  activeMount?.();
  const controller = new AbortController();
  const { signal } = controller;
  const timers = new Map();
  let overlay, selected, target, expiryTimer;

  function close(restore = true) {
    if (!overlay) return;
    clearTimeout(expiryTimer);
    const previous = target;
    overlay.close();
    overlay.remove();
    overlay = selected = target = undefined;
    if (restore && previous && document.contains(previous) && previous !== document.body) previous.focus();
  }
  function dispose() {
    controller.abort();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    close();
    if (activeMount === dispose) activeMount = undefined;
  }
  activeMount = dispose;

  let configured;
  try {
    configured = await promotions(AbortSignal.any([signal, AbortSignal.timeout(4500)]));
  } catch {
    configured = [];
  }
  if (signal.aborted) return dispose;

  function allowed(promotion) {
    try {
      return hasConsent() === true || (promotion.cap.mode === "document" && !promotion.requires_consent);
    } catch {
      return promotion.cap.mode === "document" && !promotion.requires_consent;
    }
  }
  function admit(promotion, timestamp) {
    if (promotion.cap.mode === "document") return true;
    try {
      const store = window.localStorage;
      const name = "kujo:promotion-cap:" + promotion.campaign + ":" + promotion.id;
      const previous = store.getItem(name) || "[]";
      if (previous.length > 600) return false;
      const times = JSON.parse(previous);
      if (!Array.isArray(times) || times.length > 10 || times.some((time) => !Number.isSafeInteger(time))) return false;
      const start = timestamp - promotion.cap.hours * 3600000;
      const recent = times.filter((time) => time > start && time <= timestamp);
      if (recent.length >= promotion.cap.limit) return false;
      store.setItem(name, JSON.stringify([...recent, timestamp]));
      return true;
    } catch {
      return false;
    }
  }
  function canOpen(promotion, initiator) {
    return !signal.aborted && document.visibilityState === "visible" && !document.querySelector("dialog[open]") &&
      !shown.has(promotion.id) && (!initiator || (initiator.isConnected && !initiator.disabled)) &&
      targets(promotion, window.location.pathname) && allowed(promotion);
  }
  async function open(candidate, initiator) {
    if (!canOpen(candidate, initiator)) return;
    let available;
    try {
      available = await promotions(AbortSignal.any([signal, AbortSignal.timeout(4500)]));
    } catch {
      return;
    }
    const promotion = available.find(item => item.id === candidate.id && item.trigger.type === candidate.trigger.type &&
      item.trigger.milliseconds === candidate.trigger.milliseconds);
    if (!promotion || !canOpen(promotion, initiator)) return;
    const dialog = document.createElement("dialog");
    if (typeof dialog.showModal !== "function" || !admit(promotion, Date.now())) return;
    const id = "kujo-promotion-" + ++sequence;
    const title = document.createElement("h2");
    title.id = id + "-title";
    title.textContent = promotion.title;
    const description = document.createElement("p");
    description.id = id + "-description";
    description.textContent = promotion.description;
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "Close promotion";
    dismiss.autofocus = true;
    dismiss.addEventListener("click", () => close());
    dialog.dataset.kujoPopup = promotion.id;
    dialog.dataset.campaign = promotion.campaign;
    for (const [key, value] of Object.entries(promotion.appearance ?? {})) {
      dialog.dataset[key] = value;
    }
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.setAttribute("aria-describedby", description.id);
    dialog.append(title, description);
    if (promotion.link) {
      const link = document.createElement("a");
      link.textContent = promotion.link.label;
      link.href = promotion.link.href;
      dialog.append(link);
    }
    dialog.append(dismiss);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    document.body.append(dialog);
    target = initiator || document.activeElement;
    try {
      dialog.showModal();
    } catch {
      dialog.remove();
      return;
    }
    overlay = dialog;
    selected = promotion;
    shown.add(promotion.id);
    dismiss.focus();
    function closeAtExpiry() {
      const remaining = Date.parse(promotion.ends_at) - Date.now();
      if (remaining <= 0) close();
      else expiryTimer = setTimeout(closeAtExpiry, Math.min(remaining, 2147483647));
    }
    closeAtExpiry();
  }
  function schedule() {
    const now = Date.now();
    for (const promotion of configured) {
      if (promotion.trigger.type !== "delay") continue;
      const status = promotionStatus(promotion, window.location.pathname, now);
      const waitingForStart = status === "not_started";
      const start = waitingForStart ? Date.parse(promotion.starts_at) : now;
      const eligible = (waitingForStart || status === "eligible") && delayFitsWindow(promotion, start) &&
        !shown.has(promotion.id) && document.visibilityState === "visible" && allowed(promotion);
      if (!eligible) {
        clearTimeout(timers.get(promotion.id));
        timers.delete(promotion.id);
        continue;
      }
      if (timers.has(promotion.id)) continue;
      const delay = waitingForStart ? Math.min(start - now, 2147483647) : promotion.trigger.milliseconds;
      const timer = setTimeout(() => {
        timers.delete(promotion.id);
        if (waitingForStart) schedule();
        else open(promotion);
      }, delay);
      timers.set(promotion.id, timer);
    }
  }
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-promotion-open]") : null;
    if (!button || button.disabled) return;
    const match = configured.find((promotion) => promotion.trigger.type === "button" && promotion.id === button.dataset.promotionOpen);
    if (match) open(match, button);
  }, { signal });
  document.addEventListener("visibilitychange", schedule, { signal });
  window.addEventListener("popstate", () => {
    if (selected && !targets(selected, window.location.pathname)) close(false);
    schedule();
  }, { signal });
  window.addEventListener(consentEvent, () => {
    if (selected && !allowed(selected)) close();
    schedule();
  }, { signal });
  schedule();
  return dispose;
}
