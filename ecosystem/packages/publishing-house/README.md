# Publishing House

This connector imports a previously completed local Publishing House
Factory package into CMS for editorial review. It delegates verification
to the pinned Factory's canonical `verify_package` implementation. It
loads that verifier directly from the approved Git commit into an isolated
Python process, without loading Factory worktree code or its runtime
dependencies. It checks the full package digest, exact article bytes and
`approval_required` state. It records the run ID, factory commit, package
digest and article digest on the CMS draft.

First run the factory using its own setup, source and operator workflow.
Confirm the version and run ID in Factory Floor. Install the digest-pinned
CMS connector ZIP and activate it. Run `npm start` with `CMS_ORIGIN`,
`PUBLISHING_FACTORY_ROOT` and `PUBLISHING_FACTORY_COMMIT` set to the approved
local checkout. Set `PUBLISHING_HOUSE_DB_PATH` to a private persistent
SQLite path for this CMS origin. The CLI defaults to
`.data/publishing-house.sqlite`. Use an operator-controlled directory and
leave the Factory run artifacts under its normal `.runtime/runs` directory.
Run Factory's own complete package and Galleypack validation before choosing
a digest. The connector verifies published file evidence and does not call
a model provider or rerun Factory phases.

From a trusted site server, send the current CMS editorial session with
`publishing.review` and CMS entry creation permissions. Post
`{ "run": "RUN_ID", "sha256": "REVIEWED_PACKAGE_DIGEST" }` to
`/v1/preview`. Inspect the article. Send the same fields with
`"reviewed_draft": true` to `/v1/draft`. The operation creates one
draft per Factory run. The durable run-to-entry link survives normal CMS
slug edits, restarts, and another operator's retry. Initial intake checks
CMS provenance for legacy drafts. A published, deleted, or changed-provenance
link blocks intake. Preserve the SQLite file with CMS backups. If a create
response was lost, a retry can recover an entry carrying the approved
provenance. If the result remains unknown, the reservation blocks another
create so an operator can reconcile it.

The existing Factory owns commissioning, evidence, rewriting and package
review. Existing CMS editorial workflow owns any revision, scheduling or
publication after this handoff. Run `npm test` and `npm run package` for
local verification.

## Recheck a linked handoff receipt

A publishing reviewer can query `GET /v1/handoffs/:run` to verify a linked entry and its current CMS publication state after a rename, retry, or publication. The current CMS session must be allowed to read that exact entry, and the stored run and package digest must still match the entry provenance.

## Check a handoff before approving it

`POST /v1/plan` validates the Factory evidence and returns the proposed CMS target, ledger disposition and `expected_draft_sha256`. Use the returned digest on the approved draft request to bind the exact reviewed content. Linked receipts show the validated Factory commit and article digest. Legacy catalog reconciliation refuses duplicated results and incomplete searches beyond the bounded inventory.
