import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { parseReview, review } from "../src/review.mjs";
import { createSecurityCenter, roleInventory } from "../src/server.mjs";
import { activityAlerts, summarizeActivity } from "../src/activity.mjs";
import configuration from "../examples/review.json" with { type: "json" };

test("finds defensive configuration, policy and dependency issues without returning raw data", () => {
  assert.throws(() => parseReview({ ...configuration, api_key: "not-a-review-field" }), /Invalid declarative/u);
  assert.throws(() => parseReview({ ...configuration, dependency_snapshot: {
    captured_at: "2026-02-30T00:00:00Z", critical: 0, high: 0, moderate: 0,
  } }), /Invalid dependency snapshot/u);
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

test("flags invalid policies, credential delegation, inconclusive probes and stale configured evidence", () => {
  const captured_at = "2026-12-08T00:00:00Z";
  const config = parseReview({...configuration, dependency_max_age_days:1, dependency_snapshot:{captured_at,critical:0,high:0,moderate:0}});
  const evidence = { management_status:503,security_txt:200,https:true,roles:[
    {role_key:"malformed", permissions:[42]}, {role_key:"delegated",permissions:["admin.auth"]},
    {role_key:"system_policy",is_system:1, permissions:["admin.auth"]},
  ] };
  const result = review(config,evidence,()=>Date.UTC(2026,11,10));
  const codes = result.alerts.map(item=>item.code);
  assert.ok(codes.includes("role_policy_invalid"));
  assert.deepEqual(result.alerts.filter(item=>item.code==="custom_credential_role").map(item=>item.role_key),["delegated"]);
  assert.ok(codes.includes("extension_management_unverified"));
  assert.ok(!codes.includes("extension_management_public"));
  assert.ok(codes.includes("stale_dependency_snapshot"));
  assert.throws(()=>parseReview({...configuration,dependency_max_age_days:0}), /Invalid/u);
});

test("distinguishes denied Activity Log access and projects content-free alert totals", () => {
  assert.equal(activityAlerts({status:"denied",records:[]})[0].code,"security_activity_denied");
  assert.deepEqual(summarizeActivity({records:[
    {action:"role.update",status:200,time:"2026-12-10T12:00:00Z"},
    {action:"role.update",status:403,time:"2026-12-10T13:00:00Z"},
  ]}),[{action:"role.update",events:2,failures:1,latest:"2026-12-10T13:00:00Z"}]);
});

test("a failed anonymous probe preserves the authenticated review and the surviving probe", async t => {
  const upstream = createServer((request, response) => {
    const data = {
      "/v1/auth/me": {authenticated:true,user:{status:"active",permissions:["security.review"]}},
      "/v1/extensions/catalog": {plugins:[{status:"active",manifest:{key:"security_center"}}]},
      "/v1/auth/roles?limit=100&offset=0": {items:[],offset:0},
    }[request.url];
    if (data) return response.end(JSON.stringify({ok:true,data}));
    if (request.url === "/v1/extensions/manage") return response.destroy();
    response.end("Security contact fixture");
  });
  const start = async server => {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
  };
  const base=await start(upstream);
  const provider=await start(createSecurityCenter({cmsOrigin:base,configuration}));
  const reply=await fetch(provider+"/v1/review",{headers:{Authorization:"Bearer cms_session_"+"a".repeat(64)}});
  assert.equal(reply.status,200);
  const report=await reply.json();
  assert.equal(report.delivery.management_status,null);
  assert.equal(report.delivery.security_txt,200);
  assert.ok(report.alerts.some(item=>item.code==="extension_management_unverified"));
});
