# Security Center

The connector reviews an operator-owned CMS. It checks audit, request size,
rate limits, bootstrap bearer and transport settings, the public security
contact, and anonymous access to extension management. It also inspects
administrative role policies and reports age and severity counts from an
operator-supplied dependency audit.

Install and activate the digest-pinned archive. Run `npm start` with
`CMS_ORIGIN`, the reviewed JSON file in `SECURITY_CENTER_REVIEW`, and
optional `SECURITY_CENTER_PORT` (4335 by default). Use
`examples/review.json` to describe the deployed settings and supply the
timestamp and counts from your dependency audit. The service binds to
loopback and creates no external audit jobs.

For security activity, also install and activate Activity Log against the
same CMS and set `SECURITY_CENTER_ACTIVITY_URL` to its operator-owned service
origin. This process-level setting must be HTTPS or loopback HTTP and is
never taken from a session, package configuration, or incoming request.
Security Center passes the current reviewer session to the connector's
read-only activity endpoint and honors its separate permissions. Treat
both origins as trusted services within the same CMS operator boundary.

| Endpoint | CMS capability | Response |
| --- | --- | --- |
| GET `/v1/review` | `security.review` | Configuration, dependency and role evidence, current findings, and recent security activity |
| GET `/v1/alerts` | `security.alerts` | Current findings and recent notices for access policy, credentials and registration changes |

Pass the active native CMS session as `Authorization: Bearer <session>`
from a trusted server or operator terminal. Role inventories additionally
require native role read access. Both endpoints also require
`activity.read` or `activity.export` to include any event-derived evidence.
Security Center samples up to 100 recent audit events and reports whether
older events exist in Activity Log. The security activity view includes only
the recorded time, allowlisted action and HTTP status. It distinguishes
missing setup, denied permission, and connector unavailability from an
empty successful read.

Operators can poll the authenticated `/v1/alerts` feed for current alerts.
It is a snapshot of bounded CMS evidence. Polling leaves CMS and audit
history untouched. Background or external delivery, incident tickets,
and alert acknowledgment are outside this connector's transport.

## Review role inventory coverage

`GET /v1/review` follows CMS role pages up to 500 roles and returns `role_scope` as `complete`, `partial`, or `unavailable`. Partial and unavailable inventories generate explicit alerts. The endpoint still projects policy facts and omits raw permission input and operator data.

## Interpret partial security evidence

Review flags malformed role policies, custom credential administration, and inconclusive anonymous probes separately. Set `dependency_max_age_days` (1–30) for the age of dependency evidence. Activity review distinguishes access denial and includes event/failure counts grouped by the approved action names.

A probe that cannot complete has a null status. The report keeps evidence from the other checks and flags the probe as inconclusive.
