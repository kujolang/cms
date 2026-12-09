import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReview, review } from "../src/review.mjs";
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
