import { dict, hash, integer, keyPattern, taxLines, TaxError, valid } from "./quotes.mjs";

const endpoint = "https://api.stripe.com/v1/tax/calculations";
const version = "2026-11-18.endive";
const provinces = new Set("AB BC MB NB NL NS NT NU ON PE QC SK YT".split(" "));
const allowedCurrencies = new Set(["CAD", "USD"]);
const providerCode = /^txcd_[0-9]{8}$/u;
const shippingCode = "txcd_92010001";

function rejected() {
  return new TaxError(502, "Stripe Tax returned an incompatible test calculation");
}

async function boundedJson(response) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    if ([400, 422].includes(response.status)) throw new TaxError(422, "Stripe Tax could not calculate this destination");
    throw new TaxError(503, "Stripe Tax sandbox is unavailable");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 128 * 1024) throw rejected();
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw rejected(); }
}

function verifyLine(line, item, behavior) {
  if (!line || line.amount !== item.amount_minor || line.tax_code !== item.provider_tax_code ||
      line.tax_behavior !== behavior || !integer(line.amount_tax, 0, line.amount)) throw rejected();
}

export function compileStripeTax({ configuration, apiKey, fetchImpl = fetch, now = Date.now }) {
  if (!valid(apiKey, /^(sk|rk)_test_[A-Za-z0-9_]{12,200}$/u)) throw new Error("Use a Stripe sandbox Tax API key");
  dict(configuration, ["schema", "revision", "destinations", "categories"]);
  const { revision, destinations, categories } = configuration;
  if (configuration.schema !== "kujo.cms.stripe-tax/v1" || !integer(revision, 1, 1_000_000) ||
      !Array.isArray(destinations) || !integer(destinations.length, 1, 26) || !categories ||
      typeof categories !== "object" || Array.isArray(categories) || !integer(Object.keys(categories).length, 1, 50) ||
      Object.entries(categories).some(([key, code]) => !valid(key, keyPattern) || !valid(code, providerCode))) {
    throw new Error("Configure versioned Stripe Tax destinations and category codes");
  }
  const allowed = new Set();
  for (const row of destinations) {
    dict(row, ["country", "region", "currency"]);
    const destination = row.country + "/" + row.region + "/" + row.currency;
    if (row.country !== "CA" || !provinces.has(row.region) || !allowedCurrencies.has(row.currency) || allowed.has(destination)) {
      throw new Error("Configure distinct Canadian tax destinations with supported currencies");
    }
    allowed.add(destination);
  }
  const taxCategories = new Map(Object.entries(categories));
  const configurationHash = hash(configuration);

  return async input => {
    dict(input, ["country", "region", "currency", "amounts", "items"]);
    const destination = input.country + "/" + input.region + "/" + input.currency;
    if (input.country !== "CA" || !provinces.has(input.region) || !allowedCurrencies.has(input.currency) || !allowed.has(destination)) {
      throw new TaxError(422, "This destination is outside the configured Stripe Tax sandbox");
    }
    const lines = taxLines(input.items, input.amounts).map(item => {
      const stripeCode = taxCategories.get(item.tax_code);
      if (!stripeCode || (item.id === "shipping") !== (stripeCode === shippingCode)) {
        throw new TaxError(422, "No compatible Stripe Tax mapping for this line");
      }
      return { ...item, provider_tax_code: stripeCode };
    }).sort((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id));
    const goods = lines.filter(line => line.id !== "shipping" && line.amount_minor > 0);
    const shipping = lines.find(line => line.id === "shipping" && line.amount_minor > 0);
    if (goods.length === 0) throw new TaxError(422, "Stripe Tax requires a positive item amount");
    const behavior = input.amounts;
    const currency = input.currency.toLowerCase();
    const parameters = new URLSearchParams({
      currency,
      "customer_details[address][country]": input.country,
      "customer_details[address][state]": input.region,
      "customer_details[address_source]": "shipping",
      "expand[0]": "line_items",
    });
    goods.forEach((line, index) => {
      const prefix = "line_items[" + index + "]";
      parameters.append(prefix + "[amount]", String(line.amount_minor));
      parameters.append(prefix + "[reference]", line.id);
      parameters.append(prefix + "[quantity]", "1");
      parameters.append(prefix + "[tax_code]", line.provider_tax_code);
      parameters.append(prefix + "[tax_behavior]", behavior);
    });
    if (shipping) {
      parameters.append("shipping_cost[amount]", String(shipping.amount_minor));
      parameters.append("shipping_cost[tax_code]", shipping.provider_tax_code);
      parameters.append("shipping_cost[tax_behavior]", behavior);
    }
    const response = await fetchImpl(endpoint, {
      method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(4000),
      headers: { authorization: "Bearer " + apiKey, "stripe-version": version,
        "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: parameters,
    });
    const result = await boundedJson(response);
    if (result?.object !== "tax.calculation" || result.livemode !== false || !valid(result.id, /^taxcalc_[A-Za-z0-9]{6,160}$/u) ||
        result.currency !== currency || result.customer_details?.address?.country !== input.country ||
        result.customer_details.address.state !== input.region || result.customer_details.address_source !== "shipping" ||
        !integer(result.expires_at, Math.floor(now() / 1000) + 1, 10_000_000_000) ||
        result.line_items?.object !== "list" || result.line_items.has_more !== false ||
        !Array.isArray(result.line_items.data) || result.line_items.data.length !== goods.length ||
        (!shipping && result.shipping_cost !== null)) throw rejected();
    const byReference = new Map(result.line_items.data.map(line => [line?.reference, line]));
    const amounts = lines.map(line => {
      let tax = 0;
      if (line.amount_minor > 0) {
        const computed = line.id === "shipping" ? result.shipping_cost : byReference.get(line.id);
        verifyLine(computed, line, behavior);
        if (line.id !== "shipping" && (computed.object !== "tax.calculation_line_item" || computed.livemode !== false ||
            computed.quantity !== 1)) throw rejected();
        tax = computed.amount_tax;
      }
      return { id: line.id, tax_code: line.tax_code, provider_tax_code: line.provider_tax_code, tax_minor: tax,
        net_minor: line.amount_minor - (behavior === "inclusive" ? tax : 0),
        gross_minor: line.amount_minor + (behavior === "exclusive" ? tax : 0) };
    });
    const output = { provider: "stripe_tax_sandbox", revision, jurisdiction: destination, currency: input.currency, amounts: behavior,
      net_minor: amounts.reduce((sum, line) => sum + line.net_minor, 0),
      tax_minor: amounts.reduce((sum, line) => sum + line.tax_minor, 0),
      gross_minor: amounts.reduce((sum, line) => sum + line.gross_minor, 0), lines: amounts };
    if (result.amount_total !== output.gross_minor ||
        result.tax_amount_exclusive !== (behavior === "exclusive" ? output.tax_minor : 0) ||
        result.tax_amount_inclusive !== (behavior === "inclusive" ? output.tax_minor : 0)) throw rejected();
    // Recalculations may have a different provider receipt but must match all approved amounts.
    return { ...output, calculation_id: result.id, fingerprint: hash([configurationHash, output]) };
  };
}
