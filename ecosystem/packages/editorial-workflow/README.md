# Editorial Workflow

Assign CMS drafts to a writer and a separate reviewer. Keep notes and workflow events in the connector's protected SQLite database. The connector reads actual CMS users, verifies every editor's CMS session and uses that person's permissions when publishing or scheduling an approved draft.

## Install and operate

Run `npm test` and `npm run package` with a supported Node runtime. Verify the ZIP and detached receipt with the CMS repository's `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload the ZIP in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>` with an extension administrator credential.

Set `EDITORIAL_CMS_ORIGIN` to the CMS backend origin. Set a distinct `EDITORIAL_SERVICE_BEARER` with at least 32 characters, then run `npm start`. The connector listens on loopback port 4324, with a protected `.data/editorial.sqlite` store. Run one connector instance per database. In production, restrict ingress, use TLS, configure request rate limits, and keep the CMS and connector accessible only to their authorized clients.

Configure the plugin's `settings.service_url` with the connector origin, preserving the installed config and receipts. Store the service bearer separately in CMS as `CMS_PLUGIN_EDITORIAL_WORKFLOW_BEARER`. Activate the plugin and check its connector health. The bearer only grants access to aggregate status and never acts as an editorial user. Editorial operations require a person's current CMS identity session. The connector keeps no copy of the session after the request.

## Editorial flow

Supply `CMS_SESSION_TOKEN` in the operator process. Obtain a session from your CMS identity provider or Studio server adapter. A CMS bootstrap credential and server-only settings bearer cannot sign in as editors. Set `EDITORIAL_URL` if the connector is at a different origin.

1. A CMS user administrator assigns a draft to two different active CMS users. The writer and reviewer each receive a private assignment notification.
2. The assigned writer requests review. The workflow binds approval to the exact CMS entry version, draft content and assigned terms.
3. The assigned reviewer approves that version or requests changes with a private note. A changed draft requires a new review.
4. The reviewer explicitly chooses native publication or scheduling. The connector saves through CMS compose with the reviewed version and revision note.
5. The writer or reviewer can review assigned items and their own notification inbox. The reviewer synchronizes any queued item after the CMS scheduler runs.

```sh
npm run --silent cli -- assign 42 7 8
npm run --silent cli -- action 42 1 request_review
npm run --silent cli -- action 42 2 approve
npm run --silent cli -- action 42 3 schedule 2026-12-12T09:00:00Z
npm run --silent cli -- calendar 2026-12-01 2027-01-01
npm run --silent cli -- inbox
```

Use each returned workflow version for the next operation. To publish immediately, use the explicit `publish` action. To request changes, use `request_changes` and an optional note. If an approved draft changes in CMS, the assigned reviewer can use `request_changes` to notify the writer and reopen the workflow. The writer then requests a fresh review for the updated version. The native scheduler owns scheduled publication and must be running for queued entries to go live. In current CMS versions it checks newly composed Editorial Workflow schedules against their approved content, taxonomy assignments, and schedule. If an edit blocks publication, return the entry to draft in CMS, then have the assigned reviewer use `request_changes` to reopen it for review. Older schedules without a native snapshot retain their existing behavior.

## Service API

| Method and path | Credential | Operation |
| --- | --- | --- |
| GET `/health` | None | Service readiness |
| GET `/v1/status` | Connector bearer | Aggregate assignment and queue counts |
| POST `/v1/workflows` | CMS user administrator session | Assign `entry_id`, `assignee_id` and `reviewer_id` |
| GET `/v1/workflows` | CMS user session | Recent assignments visible to that session |
| GET `/v1/workflows/:entry_id` | CMS user session | Read one authorized assignment |
| GET `/v1/workflows/:entry_id?verify=current` | CMS user session | Read an authorized assignment with `review_verified` set from the current draft |
| POST `/v1/workflows/:entry_id/actions` | CMS user session | Send `action`, `expected_version`, optional `note` and scheduling `at` as an ISO timestamp with a time zone |
| GET `/v1/calendar?from=...&until=...` | CMS user session | Queued and published assignments between ISO dates or timestamps with a time zone |
| GET `/v1/inbox` | CMS user session | Recent workflow notifications for that user |

For a queued assignment, the verified read also reports `publication_state` as `scheduled`, `published`, or `requires_review` from the current CMS entry. The read leaves the workflow stage and version intact. The assigned reviewer can still record the outcome with `sync`.

CMS exposes the aggregate read Ability as `plugin-editorial_workflow/editorial-status` with `admin.settings`. Individual editorial actions deliberately use authenticated user sessions to preserve actor attribution and reviewer separation. Notifications are in-app inbox events. Studio integration and outbound notification delivery are outside this release.

## Recovery

A pending CMS write leaves the workflow in `applying`. The reviewer can call `retry` with the current version. The connector uses the CMS revision note to recognize a previously committed operation. If CMS retains the approved unchanged draft, the reviewer can call `reset` and choose a new operation. If the draft changed outside the workflow during an uncertain write, review the CMS revisions and assignment before taking administrative action.

Publication and scheduling require the CMS guarded compose contract
(`content_workflow.compose_entry_guard` is `sha256/v1` in
`/v1/extensions/contracts`). Existing assignments without a recorded draft
fingerprint require fresh review. Use `request_changes` to reopen them.

Back up the connector's private SQLite file using SQLite's backup facility. Keep it with the matching package and CMS backups. CMS deactivation stops connector editorial operations without modifying CMS content or the local workflow database. Preserve or delete the database through approved operator procedures. The plugin approves only its own workflow writes, while direct privileged CMS operations retain their normal behavior.

For a live disposable fixture, run `npm run package` and then `CMS_REPO=/path/to/cms npm run test:cms`.

Assignment lists accept a stage and `role=writer` or `role=reviewer` for the
current user. Calendar queries accept `stage=queued` or `stage=published`.
Inbox queries accept `limit` up to 100 and an exclusive `before` event ID.
A queued assignment whose native schedule has moved reports `requires_review`.

Verified queued reads and synchronization compare the approved time against the
native publication timestamp. New schedules also bind the reviewed content.
Changing the prose, metadata or terms causes a review conflict, including
after the scheduler publishes. Older schedules keep timestamp verification
and report `content_verified: false`. The CMS scheduler operates independently
of these connector checks.
