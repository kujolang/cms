# Publishing House

This connector imports a previously completed local Publishing House
Factory package into CMS for editorial review. It delegates verification
to the factory's canonical `verify RUN_ID` command and checks the approved
source commit, full package digest, exact article bytes and
`approval_required` state. It records the run ID, factory commit, package
digest and article digest on the CMS draft.

First run the factory using its own setup, source and operator workflow.
Confirm the version and run ID in Factory Floor. Install the digest-pinned
CMS connector ZIP and activate it. Run `npm start` with `CMS_ORIGIN`,
`PUBLISHING_FACTORY_ROOT` and `PUBLISHING_FACTORY_COMMIT` set to the approved
local checkout. Use an operator-controlled directory and leave the factory
run artifacts under its normal `.runtime/runs` directory. The connector
does not call a model provider.

From a trusted site server, send the current CMS editorial session with
`publishing.review` and CMS entry creation permissions. Post
`{ "run": "RUN_ID", "sha256": "REVIEWED_PACKAGE_DIGEST" }` to
`/v1/preview`. Inspect the article. Send the same fields with
`"reviewed_draft": true` to `/v1/draft`. The operation creates one
draft per factory run. Replays preserve the draft and any subsequent edits.
A published or different entry with that deterministic slug blocks intake.

The existing Factory owns commissioning, evidence, rewriting and package
review. Existing CMS editorial workflow owns any revision, scheduling or
publication after this handoff. Run `npm test` and `npm run package` for
local verification.
