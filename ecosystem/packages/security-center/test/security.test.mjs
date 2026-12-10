import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReview, review } from "../src/review.mjs";
import { roleInventory } from "../src/server.mjs";
import configuration from "../examples/review.json" with { type: "json" };

test("finds defensive configuration, policy and dependency issues without returning raw data", () => {
  assert.throws(() => parseReview({ ...configuration, api_key: "not-a-review-field" }), /Invalid declarative/u);
  const config = parseReview({ ...configuration, allow_bootstrap_tokens: true,
    dependency_snapshot: { captured_at: "2026-10-01T00:00:00Z", critical: 1, high: 0, moderate: 2 } });
  const result = review(config, { https: false, management_status: 401, security_txt: 404,
    roles: [{ role_key: "owner_role", permissions_json: '["admin.*"]', email: "private@example.test" }],
  }, () => Date.UTC(2026, 11, 9));
  assert.deepEqual(result.alerts.map(item => item.code), [
    "bootstrap_enabled", "cleartext_origin", "security_contact_unavailable", "broad_custom_role",
    "stale_dependency_snapshot", "urgent_dependency_advisories",
  ]);
  assert.doesNotMatch(JSON.stringify(result), /@example\.test/u);
  assert.ok(result.roles[0].policy_readable);
});

test("reads later role pages and discloses incomplete evidence", async () => {
  const roles = Array.from({ length: 102 }, (_, index) => ({role_key: `role_${index}`, permissions: index === 101 ? ["admin.*"] : []}));
  const page = offset => ({ status: 200, data: { data: { items: roles.slice(offset, offset+100), offset } } });
  const evidence = await roleInventory(page);
  const config = parseReview(configuration);
  assert.equal(evidence.role_scope, "complete");
  assert.equal(review(config, evidence).alerts.find(item => item.code === "broad_custom_role").role_key,"role_101");
  const incomplete = await roleInventory(offset => page(offset ? 0 : offset));
  assert.equal(incomplete.role_scope, "partial");
  assert.ok(review(config, incomplete).alerts.some(item => item.code === "role_review_incomplete"));
});
