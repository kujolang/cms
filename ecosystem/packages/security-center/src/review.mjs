const roleKey = /^[a-z][a-z0-9_-]{1,63}$/u;
const options = ["audit_logging", "trust_forwarded_headers", "allow_bootstrap_tokens", "rate_limit_enabled", "https_required"];
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;

export function parseReview(source) {
  if (!source || typeof source !== "object" || Array.isArray(source) ||
      options.some(key => typeof source[key] !== "boolean") ||
      !Number.isSafeInteger(source.max_request_bytes) || source.max_request_bytes < 1 ||
      Object.keys(source).some(key => ![...options, "max_request_bytes", "dependency_snapshot"].includes(key))) {
    throw new Error("Invalid declarative CMS review configuration");
  }
  const s = source.dependency_snapshot;
  if (s !== undefined &&
      (!s || typeof s !== "object" || Array.isArray(s) || Object.keys(s).length !== 4 ||
       typeof s.captured_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(s.captured_at) ||
       !Number.isFinite(Date.parse(s.captured_at)) || ![s.high, s.critical, s.moderate].every(count))) {
    throw new Error("Invalid dependency snapshot");
  }
  return structuredClone(source);
}

function evaluatedRoles(roles) {
  return roles.filter(row => typeof row?.role_key === "string" && roleKey.test(row.role_key)).map(row => {
    let values;
    try { values = typeof row.permissions_json === "string" ? JSON.parse(row.permissions_json) : row.permissions; }
    catch { values = null; }
    return {
      role_key: row.role_key,
      policy_readable: Array.isArray(values),
      broad_admin: Array.isArray(values) && values.some(permission => permission === "*" || permission === "admin.*"),
    };
  });
}

export function review(config, evidence, clock = Date.now) {
  const alerts = [];
  function check(test, code, severity, summary) {
    if (!test) alerts.push({ code, severity, summary });
  }
  check(config.audit_logging, "audit_disabled", "high", "CMS audit logging is disabled in the supplied configuration.");
  check(config.rate_limit_enabled, "rate_limit_disabled", "high", "CMS rate limiting is disabled in the supplied configuration.");
  check(!config.allow_bootstrap_tokens, "bootstrap_enabled", "high", "Bootstrap bearer authentication is enabled in the supplied configuration.");
  check(config.max_request_bytes <= 16 * 1024 * 1024, "large_request_limit", "medium", "The declared request limit exceeds 16 MiB.");
  check(!config.https_required || evidence.https, "cleartext_origin", "high", "The reviewed origin uses HTTP while the policy requires HTTPS.");
  check(!config.trust_forwarded_headers || evidence.https, "forwarded_headers", "medium", "The declared forwarded-header policy needs an ingress review.");
  check([401,403].includes(evidence.management_status), "extension_management_public", "high", "Anonymous extension management did not return an authorization denial.");
  check(evidence.security_txt === 200, "security_contact_unavailable", "medium", "The public security contact route did not return HTTP 200.");
  const roles = evaluatedRoles(evidence.roles ?? []);
  check(evidence.role_readable !== false && evidence.role_scope !== "unavailable", "role_review_unavailable", "medium", "The CMS role inventory was unavailable to the reviewer.");
  check(evidence.role_scope !== "partial", "role_review_incomplete", "medium", "The report contains only part of the CMS role inventory.");
  for (const role of roles) {
    if (role.broad_admin && role.role_key !== "super_admin") alerts.push({
      code: "broad_custom_role", severity: "medium", role_key: role.role_key, summary: "A non-system administrator role grants broad administrative access.",
    });
  }
  const dependency = config.dependency_snapshot ?? null;
  if (dependency) {
    const age = clock() - Date.parse(dependency.captured_at);
    check(age >= -300000 && age < 7 * 86_400_000, "stale_dependency_snapshot", "medium", "The supplied dependency evidence is more than seven days old or dated in the future.");
    check(dependency.critical + dependency.high === 0, "urgent_dependency_advisories", "high", "The supplied dependency summary includes high or critical advisories.");
  } else {
    alerts.push({ code: "dependency_snapshot_missing", severity: "medium", summary: "No dependency audit summary was supplied." });
  }
  return { schema: "kujo.cms.security-review/v1", alerts, roles, role_scope: evidence.role_scope ?? "unavailable", dependency_snapshot: dependency,
    delivery: { management_status: evidence.management_status, security_txt: evidence.security_txt, https: evidence.https } };
}
