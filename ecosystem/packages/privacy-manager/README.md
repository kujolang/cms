# Privacy Manager

Publish optional consent purposes, accept export and deletion requests from CMS account holders, and review those requests with separate operator permissions. A dedicated SQLite database keeps consent, request and audit records private.

## Install and configure

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached digest with the CMS repository's `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload it in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>`.

Set `PRIVACY_CMS_ORIGIN` and two distinct secrets of at least 32 characters. `PRIVACY_STATUS_BEARER` grants aggregate status only. `PRIVACY_RETENTION_SECRET` signs the exact retention candidate set. Run `npm start`. The default connector origin is loopback port 4330. Use TLS and restricted ingress in production and keep a private database per site.

Configure the plugin's `settings.service_url` with the connector origin and supply the matching status credential in CMS as `CMS_PLUGIN_PRIVACY_MANAGER_BEARER`. Activate the plugin and check connector readiness. The CMS Ability `plugin-privacy_manager/privacy-status` requires `admin.settings` and returns aggregate pending and approved counts.

## Consent

An operator with `privacy.manage` publishes a policy revision with optional purposes and retention limits. Start with [the sample policy](examples/policy.json). Submit the previous policy version or `0` initially. Users submit the current version, their previous consent revision, and an explicit list of chosen purposes. An empty list withdraws all optional consent. A new policy version requires affirmative consent again. After the configured retention period, the old consent also ceases to authorize optional behavior.

```sh
npm run --silent cli -- POST /v1/policy examples/policy.json
npm run --silent cli -- GET /v1/policy
npm run --silent cli -- GET /v1/consent
```

Use the subject's own authenticated CMS server session when checking `effective` grants in your integration. An unset, expired, stale or withdrawn preference confers no grants. This release records authenticated CMS account choices. Anonymous browser consent and enforcement in other CMS plugins require separate adapters.

## Requests and scope

Set `CMS_SESSION_TOKEN` and optionally `PRIVACY_URL` for CLI use. A user opens an `export` or `deletion` request with `POST /v1/requests`. A different user with `privacy.manage` approves or denies it. Decisions take `expected_version`, `decision` and, for denial, a purpose-limited reason code such as `outside_scope` or `duplicate`.

For an approved export, the subject submits `POST /v1/requests/:id/export` and receives a JSON attachment. It contains allowlisted profile fields from their current CMS identity plus this connector's retained consent and request history. Large histories are marked truncated. The connector does not collect data from other plugins or grant operators access to subject downloads.

For approved deletion, an operator explicitly submits `{"expected_version":2,"apply":true}` to `POST /v1/requests/:id/erase`. The connector removes stored consent history for the subject and returns the exact local scope and record count. Completion means this local action ran. CMS identity, plugin data, backups, and external systems require separately verified procedures. Retained request and audit records are visible only to authorized parties and governed by the published retention policy.

## Protected operation

| Method and path | Purpose |
| --- | --- |
| GET or POST `/v1/policy` | Read current policy or publish a new revision as a manager |
| GET or POST `/v1/consent` | Read or record the authenticated subject's preference |
| GET or POST `/v1/requests` | Read own requests or open a request |
| GET `/v1/requests?all=true` | Read the operator review queue |
| POST `/v1/requests/:id/decision` | Approve or deny as a different manager |
| POST `/v1/requests/:id/export` | Generate the subject's approved JSON export |
| POST `/v1/requests/:id/erase` | Execute a confirmed scoped local deletion |
| GET `/v1/admin/audit` | Read protected operational audit with `privacy.read` or `privacy.manage` |
| POST `/v1/admin/retention` | Preview or execute signed retention with `privacy.manage` |
| GET `/health`, GET `/v1/status` | Public readiness and protected aggregate status |

Retention preview takes `{"expected_policy":1}`. Review its counts and pass the returned `signature` together with `"apply":true` to execute that exact batch. A changed policy or candidate set requires a fresh preview. Open requests are preserved. Retention acts on the plugin's own rows in bounded batches. Database backups have their own retention and must be handled by the operator.

Deactivation blocks new policies, consent grants and requests. Existing subjects can withdraw consent and access already-open requests, and existing operators can review or resolve them. Protect access to the connector after deactivation and use consistent SQLite backups during upgrades.

After building the archive, run `CMS_REPO=/path/to/cms npm run test:cms` for an isolated CMS fixture using fictitious identities.

## Filter the request queue

Use `GET /v1/requests?state=approved&kind=export` to focus the requests already visible to the current session, and follow `next_offset` for another page. Operators can add `all=true` using existing privacy read or manage permission. The existing CLI also accepts the query path as a quoted argument.

## Prioritize and continue a request queue

Request lists support a 1–100 item page size and stable continuation through `next_before` (used as `before`). `/v1/requests/overview` returns authorized state counts and an open-request age measure, with optional `overdue_days` and staff-only `all=true`. Use `/v1/requests/:id/actions` to inspect the permitted next steps and current version. Retention previews show whether more candidates exist beyond each signed batch.

Use decimal integers for offsets, limits, and age thresholds, and use the literal values `true` or `false` for `all`. Duplicate pagination controls are rejected.

### Track work outside Privacy Manager

Configure PRIVACY_EXTERNAL_STORES as comma-separated identifiers such as
`crm,forms,backups`. New requests retain this list. Prior requests without a
list remain not_evaluated. After completing the local action, a different
authorized manager may POST to /v1/requests/ID/receipts with store, digest
(lowercase SHA-256 of the external action receipt) and expected_version.
Keep the original evidence in your protected system. A repeat of the same
digest is safe. A different receipt for that store is rejected.

Operators can read GET /v1/requests/ID/coverage via the API or the existing
CLI. receipts_recorded means every declared store has an operator attestation.
It does not independently verify or perform an external deletion or export.
Receipt records expire with the request. Adding evidence invalidates a pending
retention preview of that request.

### Optional erasure gateway

A site with an authenticated deletion service can set PRIVACY_ERASURE_ORIGIN
and a dedicated PRIVACY_ERASURE_BEARER of 32–256 printable non-space ASCII
characters. Use a separate gateway or credential scope for each CMS site.
Leave both unset to disable remote writes. Only configure stores the gateway
can map to that site's CMS account IDs.

After a completed local deletion, a manager other than the subject may POST
`{"store":"crm","expected_version":3,"apply":true}` to
`/v1/requests/ID/erase-external` using the current completed version. This
can permanently erase data. Existing receipts suppress dispatch, including
manual receipts. Review coverage before acting.

The gateway must support idempotent PUT and GET at /v1/erasures/KEY, where
KEY is the URL-encoded request ID, colon and store. The PUT JSON contains
request_id, store, subject (CMS ID) and through_ms (request creation time).
The gateway must preserve newer data and reject reuse with different
parameters. Return JSON and HTTP 200, 201 or 202. A fresh GET must return
200 and echo all four fields with state "erased" and a lowercase SHA-256
digest of the remote receipt. Unknown outcomes require retrying the same
request against the same gateway. No background retries run. The audit
distinguishes gateway readback from operator attestations. Readback proves
what the configured service reports, not physical destruction of backups.
