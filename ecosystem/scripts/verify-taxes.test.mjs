import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createTaxServer } from "../packages/taxes/src/server.mjs";
import rates from "../packages/taxes/examples/rates.json" with { type: "json" };

test("P28 pins tax calculations and preserves auditable private records across deactivation", { timeout: 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const bearer = randomBytes(32).toString("hex");
  const service = await listen(t, createTaxServer({ cmsOrigin: base, bearer, databasePath: join(scratch, "tax.sqlite"), rates }));
  const installResult = await install(env, "taxes", "taxes", "plugin");
  const installed = (await request("/v1/plugins")).items.find(plugin => plugin.plugin_key === "taxes");
  const plugin = "/v1/plugins/" + installResult.extension.id;
  const payload = { country: "US", region: "MI", currency: "USD", amounts: "exclusive",
    items: [{ id: "first-line", tax_code: "standard", amount_minor: 1150 }],
  };
  async function tax(path, data, expected, credential = bearer) {
    const response = await fetch(service + path, {
      method: data ? "POST" : "GET", body: JSON.stringify(data),
      headers: { ...(credential && { Authorization: "Bearer " + credential }), ...(data && { "Content-Type": "application/json" }) },
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  await tax("/v1/quote", payload, 404);
  await patch(base, env, plugin, { status: "active", config: { ...JSON.parse(installed.config_json), settings: { service_url: service } } });
  await tax("/v1/quote", payload, 401, null);
  const quote = await tax("/v1/quote", payload, 200);
  assert.equal(quote.tax_minor, 69);
  const order = "/v1/records/" + randomUUID();
  const body = { quote: payload, fingerprint: quote.fingerprint };
  assert.equal((await tax(order, body, 201)).reused, false);
  assert.equal((await tax(order, body, 200)).reused, true);
  await tax(order, { ...body, quote: { ...payload, region: "WI" } }, 409);
  await patch(base, env, plugin, { status: "inactive" });
  await tax("/v1/quote", payload, 404);
  assert.deepEqual((await tax(order, undefined, 200)).calculation, quote);
});
