import assert from "node:assert/strict";

export const apiKey = "sk_test_local_tax_fixture";
export const clock = 1_790_000_000;

export function stripeFixture() {
  let mutate = result => result;
  const calls = [];
  return {
    calls,
    transform: fn => { mutate = fn; },
    fetchImpl: async (url, request) => {
      assert.equal(url, "https://api.stripe.com/v1/tax/calculations");
      assert.equal(request.headers.authorization, "Bearer " + apiKey);
      assert.equal(request.headers["stripe-version"], "2026-11-18.endive");
      assert.equal(request.method, "POST");
      assert.equal(request.redirect, "error");
      const params = request.body;
      calls.push(params);
      assert.equal(params.get("customer_details[address][country]"), "CA");
      assert.equal(params.get("customer_details[address][state]"), "BC");
      assert.equal(params.get("customer_details[address_source]"), "shipping");
      assert.equal(params.get("expand[0]"), "line_items");
      assert.equal(params.has("customer_details[address][line1]"), false);
      assert.equal(params.has("customer"), false);
      assert.equal(params.has("customer_details[tax_ids][0][value]"), false);
      function assessment(prefix) {
        const amount = Number(params.get(prefix + "[amount]"));
        const behavior = params.get(prefix + "[tax_behavior]");
        return { amount, tax_behavior: behavior, tax_code: params.get(prefix + "[tax_code]"),
          amount_tax: Math.round(amount * (behavior === "inclusive" ? 12 / 112 : 12 / 100)) };
      }
      const data = [];
      while (params.has("line_items[" + data.length + "][amount]")) {
        const prefix = "line_items[" + data.length + "]";
        data.push({ ...assessment(prefix), object: "tax.calculation_line_item", livemode: false,
          reference: params.get(prefix + "[reference]"), quantity: Number(params.get(prefix + "[quantity]")) });
      }
      const shipping = params.has("shipping_cost[amount]") ? assessment("shipping_cost") : null;
      const lines = shipping ? [...data, shipping] : data;
      const { included, excluded, gross } = lines.reduce((sum, line) => {
        const exclusive = line.tax_behavior === "exclusive";
        return { included: sum.included + (exclusive ? 0 : line.amount_tax),
          excluded: sum.excluded + (exclusive ? line.amount_tax : 0), gross: sum.gross + line.amount + (exclusive ? line.amount_tax : 0) };
      }, { included: 0, excluded: 0, gross: 0 });
      const document = { id: "taxcalc_fixture" + calls.length, object: "tax.calculation", livemode: false, currency: params.get("currency"),
        expires_at: clock + 3600, amount_total: gross, tax_amount_inclusive: included, tax_amount_exclusive: excluded,
        customer_details: { address: { country: "CA", state: "BC" }, address_source: "shipping" },
        line_items: { object: "list", data: data.reverse(), has_more: false }, shipping_cost: shipping };
      const result = mutate(document);
      return result instanceof Response ? result : Response.json(result);
    },
  };
}
