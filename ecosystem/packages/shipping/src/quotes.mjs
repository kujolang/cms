export class ShippingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const id = /^[a-z][a-z0-9_-]{1,33}$/u;
const country = /^[A-Z]{2}$/u;
const currency = /^[A-Z]{3}$/u;
const region = /^[A-Z0-9]{1,6}$/u;
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const text = (v, min, max) => typeof v === "string" && v.length >= min && v.length <= max && !/[\x00-\x1f\x7f]/u.test(v);
function keys(input, allowed) {
  if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new ShippingError(400, "Invalid shipping fields");
  }
}
export function compileRates(input) {
  keys(input, ["schema", "revision", "zones"]);
  if (input.schema !== "kujo.cms.shipping-rates/v1" || !integer(input.revision, 1, 1_000_000) ||
      !Array.isArray(input.zones) || !integer(input.zones.length, 1, 100)) throw new ShippingError(400, "Invalid shipping rates");
  const providers = new Map();
  const zoneNames = new Set();
  for (const zone of input.zones) {
    keys(zone, ["key", "country", "regions", "currency", "methods"]);
    if (!text(zone.key, 2, 34) || !id.test(zone.key) || zoneNames.has(zone.key) ||
        !text(zone.country, 2, 2) || !country.test(zone.country) || !text(zone.currency, 3, 3) || !currency.test(zone.currency) ||
        !Array.isArray(zone.regions) || zone.regions.length > 60 || Array.from(zone.regions).some(value => !text(value, 1, 6) || !region.test(value)) ||
        !Array.isArray(zone.methods) || !integer(zone.methods.length, 1, 12)) throw new ShippingError(400, "Invalid shipping zone");
    zoneNames.add(zone.key);
    const methodKeys = new Set();
    for (const method of zone.methods) {
      keys(method, ["key", "label", "base_minor", "per_kg_minor", "max_grams", "free_at_minor", "days"]);
      if (!text(method.key, 2, 34) || !id.test(method.key) || methodKeys.has(method.key) || !text(method.label, 2, 100) ||
          !integer(method.base_minor, 0, 1_000_000) || !integer(method.per_kg_minor, 0, 1_000_000) ||
          !integer(method.max_grams, 1, 100_000) ||
          (method.free_at_minor !== undefined && !integer(method.free_at_minor, 1, 1_000_000_000)) ||
          !Array.isArray(method.days) || method.days.length !== 2 ||
          !integer(method.days[0], 0, 60) || !integer(method.days[1], method.days[0], 90)) {
        throw new ShippingError(400, "Invalid shipping method");
      }
      methodKeys.add(method.key);
    }
    for (const name of zone.regions.length ? zone.regions : ["*"]) {
      const locator = zone.country + "/" + name + "/" + zone.currency;
      if (providers.has(locator)) throw new ShippingError(400, "Ambiguous shipping zone");
      providers.set(locator, structuredClone(zone));
    }
  }
  return data => {
    keys(data, ["country", "region", "currency", "grams", "subtotal_minor"]);
    if (!text(data.country, 2, 2) || !country.test(data.country) || !text(data.currency, 3, 3) || !currency.test(data.currency) ||
        (data.region !== undefined && (!text(data.region, 1, 6) || !region.test(data.region))) ||
        !integer(data.grams, 1, 100_000) || !integer(data.subtotal_minor, 0, 1_000_000_000)) {
      throw new ShippingError(400, "Invalid shipment destination, weight or value");
    }
    const target = data.country + "/" + (data.region ?? "*") + "/" + data.currency;
    const zone = providers.get(target) ?? providers.get(data.country + "/*/" + data.currency);
    const methods = (zone?.methods ?? []).filter(method => data.grams <= method.max_grams).map(method => ({
      method: method.key, label: method.label, currency: zone.currency,
      amount_minor: data.subtotal_minor >= (method.free_at_minor ?? Infinity)
        ? 0 : method.base_minor + Math.ceil(data.grams / 1000) * method.per_kg_minor,
      transit_days: method.days,
    }));
    return { zone: zone?.key ?? null, revision: input.revision, methods };
  };
}
