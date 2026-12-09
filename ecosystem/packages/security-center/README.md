# Security Center

The connector reviews an operator-owned CMS. It checks the configured
audit, request size, rate limit, bootstrap bearer and transport settings,
public security contact, and authorization of extension management. It
also inspects visible administrative roles and reports age and severity
counts from a supplied dependency audit snapshot.

Install and activate the digest-pinned archive. Run `npm start` with
`CMS_ORIGIN`, the reviewed JSON file in `SECURITY_CENTER_REVIEW`, and
optional `SECURITY_CENTER_PORT` (4335 by default). Use
`examples/review.json` as a template. Describe the actual deployed settings
and supply the timestamp and counts from your own pinned dependency audit.
Only use a trusted CMS origin. The connector never invokes a package manager
or sends the provided snapshot to an external service.

A trusted site server calls `GET /v1/review` with a current CMS session
holding `security.review`. Give the corresponding CMS user permission to
view roles if role review is needed. Alerts distinguish observations from
declared configuration. Fetching a report only reads CMS endpoints.
Configure external alert transport or incident tickets separately.
