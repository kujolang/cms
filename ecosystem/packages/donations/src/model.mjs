export const key = /^[a-z][a-z0-9_-]{1,63}$/;
export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const credential = /^[a-zA-Z0-9._~-]{32,200}$/;
export const donorSecret = /^[0-9a-f]{64}$/;
export const knownCurrencies = new Set(["USD", "EUR", "GBP", "CAD", "AUD"]);

export class DonationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function fields(value, known) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((name) => !known.includes(name))) throw new DonationError("The request contains unsupported fields.");
}

function label(value, max) {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= max && !value.includes("\0");
}

export function publicOrigin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!loopback && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use a credential-free HTTPS origin or a loopback fixture.");
  }
  return url.origin;
}

export function campaigns(source) {
  if (!Array.isArray(source) || source.length < 1 || source.length > 30) throw new Error("Configure 1–30 donation campaigns.");
  const result = new Map();
  for (const item of source) {
    fields(item, ["key", "title", "purpose", "currency", "minimum_minor", "maximum_minor", "presets_minor", "goal_minor", "accepting", "monthly_minor"]);
    const { key: name, title, purpose, currency, minimum_minor, maximum_minor, presets_minor, goal_minor, accepting, monthly_minor } = item;
    if (typeof name !== "string" || !key.test(name) || result.has(name) || !label(title, 120) || !label(purpose, 400) ||
        !knownCurrencies.has(currency) || !Number.isInteger(minimum_minor) || !Number.isInteger(maximum_minor) ||
        minimum_minor < 100 || maximum_minor < minimum_minor || maximum_minor > 10_000_000 ||
        !Number.isInteger(goal_minor) || goal_minor < minimum_minor || goal_minor > 1_000_000_000 ||
        !Array.isArray(presets_minor) || presets_minor.length < 1 || presets_minor.length > 6 ||
        Array.from(presets_minor).some((amount) => !Number.isInteger(amount) || amount < minimum_minor || amount > maximum_minor) ||
        new Set(presets_minor).size !== presets_minor.length || typeof accepting !== "boolean" ||
        (monthly_minor !== undefined && (!Number.isInteger(monthly_minor) || monthly_minor < minimum_minor || monthly_minor > maximum_minor))) {
      throw new Error("Invalid donation campaign configuration.");
    }
    result.set(name, { key: name, title: title.trim(), purpose: purpose.trim(), currency, minimum_minor, maximum_minor, presets_minor: [...presets_minor], goal_minor, accepting,
      ...(monthly_minor !== undefined && { monthly_minor }) });
  }
  return result;
}
