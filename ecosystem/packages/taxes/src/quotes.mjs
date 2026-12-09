import { createHash } from "node:crypto";

export class TaxError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const countryPattern = /^[A-Z]{2}$/u;
const currencyPattern = /^[A-Z]{3}$/u;
const regionPattern = /^[A-Z0-9]{1,6}$/u;
export const keyPattern = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
export const valid = (value, pattern) => typeof value === "string" && pattern.test(value);
export const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
export function dict(value, allowed) {
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new TaxError(400, "Invalid tax fields");
  }
}

export const hash = value => createHash("sha256").update(JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : Number(a !== b))) : item)).digest("hex");
const rounded = (sum, denominator) => (2n * sum + denominator) / (2n * denominator);

function jurisdiction(country, region, currency) {
  if (!valid(country, countryPattern) || !valid(currency, currencyPattern) || (region !== null && !valid(region, regionPattern))) {
    throw new TaxError(400, "Invalid tax jurisdiction");
  }
  return country + "/" + (region ?? "*") + "/" + currency;
}

export function taxLines(items, amounts) {
  if (!Array.isArray(items) || !integer(items.length, 1, 100) ||
      !["inclusive","exclusive"].includes(amounts)) throw new TaxError(400, "Invalid tax lines");
  const seen = new Set();
  return items.map(item => {
    dict(item, ["id", "tax_code", "amount_minor"]);
    if (!valid(item.id, keyPattern) || seen.has(item.id) || !valid(item.tax_code, keyPattern) ||
        !integer(item.amount_minor, 0, 1_000_000_000)) throw new TaxError(400, "Invalid tax line");
    seen.add(item.id);
    return item;
  });
}

export function compileTaxRates(input) {
  dict(input, ["schema", "revision", "jurisdictions"]);
  if (input.schema !== "kujo.cms.tax-rates/v1" || !integer(input.revision, 1, 1000000) ||
      !Array.isArray(input.jurisdictions) || !integer(input.jurisdictions.length, 1, 250)) throw new TaxError(400, "Invalid tax rate table");
  const revision = input.revision;
  const table = new Map();
  for (const row of input.jurisdictions) {
    dict(row, ["country", "region", "currency", "rates_bp"]);
    const key = jurisdiction(row.country, row.region, row.currency);
    if (table.has(key) || !row.rates_bp || Array.isArray(row.rates_bp) || typeof row.rates_bp !== "object") {
      throw new TaxError(400, "Ambiguous tax jurisdiction or invalid rates");
    }
    const rates = Object.entries(row.rates_bp);
    if (!integer(rates.length, 1, 50) || rates.some(([code, rate]) => !valid(code, keyPattern) || !integer(rate, 0, 10000))) {
      throw new TaxError(400, "Invalid tax rate category");
    }
    table.set(key, new Map(rates));
  }
  return input => {
    dict(input, ["country", "region", "currency", "amounts", "items"]);
    const requested = jurisdiction(input.country, input.region ?? null, input.currency);
    const fallback = jurisdiction(input.country, null, input.currency);
    const key = table.has(requested) ? requested : fallback;
    const rates = table.get(key);
    if (!rates) throw new TaxError(422, "No configured rate for this destination");
    const lines = taxLines(input.items, input.amounts).map(item => {
      if (!rates.has(item.tax_code)) throw new TaxError(422, "No rate for tax category " + item.tax_code);
      const bp = BigInt(rates.get(item.tax_code));
      const amount = BigInt(item.amount_minor);
      const included = input.amounts === "inclusive";
      const tax = rounded(amount * bp, included ? 10000n + bp : 10000n);
      return {
        id: item.id, tax_code: item.tax_code, rate_bp: Number(bp), tax_minor: Number(tax),
        net_minor: Number(included ? amount - tax : amount),
        gross_minor: Number(included ? amount : amount + tax),
      };
    }).sort((left, right) => left.id < right.id ? -1 : Number(left.id !== right.id));
    const output = {
      provider: "configured_rates", revision, jurisdiction: key, currency: input.currency, amounts: input.amounts,
      net_minor: lines.reduce((sum, item) => sum + item.net_minor, 0),
      tax_minor: lines.reduce((sum, item) => sum + item.tax_minor, 0),
      gross_minor: lines.reduce((sum, item) => sum + item.gross_minor, 0), lines,
    };
    return { ...output, fingerprint: hash(output) };
  };
}
