# Automation

Automation runs a bounded set of content workflows from signed Kujo CMS webhooks. Rules match entry creation, updates or publication and can filter by content type and status. Workflows review editorial metadata, optionally record a read-only local Dispatch observation, or propose a fixed review marker on a newly created draft.

## Run

Copy `.env.example` to `.env`, supply distinct credentials and run `node --env-file=.env src/server.mjs` with supported Node and a private persistent SQLite directory. Use a CMS service token scoped to read entries and compose draft changes. The CMS status Ability uses the connector summary bearer. The webhook worker uses the dedicated hook secret. Operators authenticate to private workflow routes with a current CMS session that grants `admin.plugins`.

Use `fixtures/rules.json` as the contract for the startup rule file. Keep the rules and package files writable only by the deployment operator.

| Action | Effect |
| --- | --- |
| `review_metadata` | Check whether an excerpt or description is missing or the title is over 60 characters. Store issue codes. |
| `dispatch_review` | Run the same checks and record a timestamped report through the configured local Dispatch runner. |
| `propose_review_marker` | On `entry.created` with `status: "draft"`, propose a fixed `kujo_automation_review` marker if the entry has review issues. It always requires an operator decision on the exact reviewed draft version. |

Configure `AUTOMATION_DISPATCH_ROOT` to a reviewed local Dispatch checkout and `AUTOMATION_DISPATCH_OUTPUT` to a private output root to enable `dispatch_review`. The adapter calls Dispatch with the shipped fixed workflow, an explicit timestamp-tool allowlist, offline mode and bounded runtime. It passes only issue codes and the automation run ID. Rules cannot supply commands, tools, destinations, prompts or arbitrary CMS changes. Software Factory mission execution and Workcell, repository modification and unattended agent execution have no supported path in this CMS connector.

## Install and deliver events

Run `npm run package`, upload the ZIP through CMS Extensions and configure `service_url`. Set CMS `CMS_PLUGIN_AUTOMATION_BEARER` to the connector status bearer and activate Automation. Create one hook for each used event on `POST /v1/plugins/<plugin-id>/hooks`, set `handler_url` to the connector's `/webhooks/cms` endpoint and set the dedicated shared secret. Use the existing CMS enqueue and process workers to deliver hooks. Automation consumes the events the installed worker emits. The current worker emits the publication event for an entry created as published. Treat the connector webhook as a private HTTPS ingress for the trusted CMS worker. The receiver validates the current worker's exact `X-CMS-Webhook-Signature` contract, matching event and ID headers, and freshness within seven days.

Acknowledge matching and unmatched supported events after durable receipt. Duplicate event IDs with the same payload return the same run references, and conflicting reuse fails. The worker advances queued runs while Automation is active and retries bounded upstream failures after 5, 30 and 120 seconds. Deactivation pauses new processing and the worker rechecks activation before an approved write. Approved writes require the CMS `sha256/v1` atomic compose contract and pin the reviewed content, terms and timestamp. The run's `version` is an opaque review reference. Older timestamp-only approvals cannot apply and require a fresh review. The worker can confirm a previously written marker after a lost acknowledgement without claiming the current draft was its write. Update events are skipped only when the worker recorded the exact result version. A later editorial change remains eligible for read-only review.

## Review and approve

Use `Authorization: Bearer $CMS_SESSION` for operator routes.

| Request | Operation |
| --- | --- |
| `GET /v1/admin/runs?offset=0` | List runs 25 at a time |
| `GET /v1/admin/runs/<id>` | Read the proposed change, checked version and history |
| `POST /v1/admin/runs/<id>/decision` | Submit `{"decision":"approve","expected_version":"<checked version>"}` or `"reject"` |
| `POST /v1/admin/process` | Submit `{}` to process one due run immediately |

The permission-gated aggregate CMS Ability is `plugin-automation/automation-summary`. It exposes counts only. Operator history records the approver's CMS user ID and state transitions. Grant access to connector data only to authorized operators. Review a changed entry through a new event and proposal. This connector cannot publish content or alter bodies, slugs, titles, visibility or arbitrary paths.

## Verify

Run `npm test` for guarded event intake, durable retries, version conflicts, approval, write recovery and loop prevention. Set `DISPATCH_REPO` for `npm run test:dispatch` to verify the actual read-only Dispatch adapter. After packaging, set `CMS_REPO` for `npm run test:cms` to exercise the actual CMS webhook worker, pinned upload, connector Ability, authorization, atomic compose and replay suppression.

## Preview rules without executing them

An operator can send `POST /v1/admin/rules/preview` with `{"type":"entry.created","content_type":"post","status":"draft"}` to see matching configured rule keys, actions and review requirements. Preview uses the live match predicates without accepting a webhook, enqueuing a run, or contacting Dispatch.

## Inspect rules and run history

Review live conditions at `GET /v1/admin/rules`. Set `explain:true` in a preview to see which predicates prevented each unmatched rule from running. Filter run records with `state` or `rule`, follow `next_offset`, inspect due times, and read an increasing history checkpoint via `GET /v1/admin/runs/:id/history?after=SEQ`. These operations use the same private operator scope.

A failure to persist a successful worker result leaves the active claim available for lease recovery. A recovered apply checks CMS for the recorded marker before issuing a new write.
