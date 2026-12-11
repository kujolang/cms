const roleKey = /^[a-z][a-z0-9_-]{1,63}$/u;
const options = ["audit_logging", "trust_forwarded_headers", "allow_bootstrap_tokens", "rate_limit_enabled", "https_required"];
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;

export function parseReview(source) {
  if (!source || typeof source !== "object" || Array.isArray(source) ||
      options.some(key => typeof source[key] !== "boolean") ||
      !Number.isSafeInteger(source.max_request_bytes) || source.max_request_bytes < 1 ||
      (source.dependency_max_age_days !== undefined && (!Number.isSafeInteger(source.dependency_max_age_days) || source.dependency_max_age_days < 1 || source.dependency_max_age_days > 30)) ||
      Object.keys(source).some(key => ![...options, "max_request_bytes", "dependency_snapshot", "dependency_max_age_days"].includes(key))) {
    throw new Error("Invalid declarative CMS review configuration");
  }
  const s = source.dependency_snapshot;
  if (s !== undefined &&
      (!s || typeof s !== "object" || Array.isArray(s) || Object.keys(s).length !== 4 ||
       typeof s.captured_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(s.captured_at) ||
       !Number.isFinite(Date.parse(s.captured_at)) ||
       new Date(s.captured_at).toISOString().replace(".000Z", "Z") !== s.captured_at ||
       ![s.high, s.critical, s.moderate].every(count))) {
    throw new Error("Invalid dependency snapshot");
  }
  return structuredClone(source);
}

function evaluatedRoles(roles) {
  return roles.filter(row => typeof row?.role_key === "string" && roleKey.test(row.role_key)).map(row => {
    let values;
    try { values = typeof row.permissions_json === "string" ? JSON.parse(row.permissions_json) : row.permissions; }
    catch { values = null; }
    const readable = Array.isArray(values) && Array.from(values).every(permission => typeof permission === "string" && permission.length > 0);
    return {
      role_key: row.role_key,
      policy_readable: readable,
      broad_admin: readable && values.some(permission => permission === "*" || permission === "admin.*"),
      manages_credentials: readable && values.some(permission => ["*", "admin.*", "admin.auth"].includes(permission)),
      system: row.is_system === true || row.is_system === 1,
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
  if (evidence.management_status >= 200 && evidence.management_status < 300) {
    check(false, "extension_management_public", "high", "Anonymous extension management returned success.");
  } else {
    check([401,403].includes(evidence.management_status), "extension_management_unverified", "medium", "Anonymous extension management access could not be verified.");
  }
  check(evidence.security_txt === 200, "security_contact_unavailable", "medium", "The public security contact route did not return HTTP 200.");
  const roles = evaluatedRoles(evidence.roles ?? []);
  check(evidence.role_readable !== false && evidence.role_scope !== "unavailable", "role_review_unavailable", "medium", "The CMS role inventory was unavailable to the reviewer.");
  check(evidence.role_scope !== "partial", "role_review_incomplete", "medium", "The report contains only part of the CMS role inventory.");
  for (const role of roles) {
    if (!role.policy_readable) alerts.push({
      code:"role_policy_invalid", severity:"medium", role_key:role.role_key, summary:"The role permission record could not be evaluated.",
    });
    if (role.broad_admin && role.role_key !== "super_admin") alerts.push({
      code: "broad_custom_role", severity: "medium", role_key: role.role_key, summary: "A non-system administrator role grants broad administrative access.",
    });
    if (!role.broad_admin && role.manages_credentials && !role.system) alerts.push({
      code:"custom_credential_role", severity:"medium", role_key:role.role_key, summary:"A custom role can administer authorization credentials.",
    });
  }
  const dependency = config.dependency_snapshot ?? null;
  if (dependency) {
    const age = clock() - Date.parse(dependency.captured_at);
    const maxDays = config.dependency_max_age_days ?? 7;
    check(age >= -300000 && age < maxDays * 86_400_000, "stale_dependency_snapshot", "medium", "The supplied dependency evidence exceeds the approved age or is dated in the future.");
    check(dependency.critical + dependency.high === 0, "urgent_dependency_advisories", "high", "The supplied dependency summary includes high or critical advisories.");
  } else {
    alerts.push({ code: "dependency_snapshot_missing", severity: "medium", summary: "No dependency audit summary was supplied." });
  }
  return { schema: "kujo.cms.security-review/v1", alerts, roles, role_scope: evidence.role_scope ?? "unavailable", dependency_snapshot: dependency,
    delivery: { management_status: evidence.management_status, security_txt: evidence.security_txt, https: evidence.https } };
}
