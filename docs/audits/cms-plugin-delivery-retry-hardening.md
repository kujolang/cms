# CMS plugin hardening for retries and delivery

## Repository and scope

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. Starting SHA `9f981063b6264848ea4f1b6692e8cfb14557c400`. Ending SHA `b0a4ace00e49399c54420addf00bbe02ce895064`.

This pass followed failed writes, provider receipts, leases, retries, and work admission. The earlier [report and receipt pass](cms-plugin-reports-and-receipts-hardening.md) concentrated on read paths. This pass covers eight plugin implementations and their exact package receipts. The relevant boundaries are native CMS, SQLite, approved provider adapters, and the CMS Ability bridge. Review tracked existing dependencies and deployment contracts. Runtime behavior was exercised with local CMS and provider fixtures.

## Baseline

All 327 tests from the 50 exact candidate ZIPs passed before the changes. The preceding hosted run [49000818647](https://github.com/kujolang/cms/actions/runs/49000818647) passed both jobs.

## Findings

Confirmed findings have high confidence and are fixed. The tests reproduce the failure at the relevant persistence, service, or authenticated connector boundary.

| ID | Priority | Area | Finding | Fix and evidence | Status |
| --- | --- | --- | --- | --- | --- |
| 01 | P0 | Automation | A failure writing the worker result was reclassified as a failed upstream operation after native CMS had already acted. | Compute the outcome before persisting it. A failure leaves the lease available for the existing recovery check. The regression confirms only the successful native action and one attempt to record it. [Service](../../ecosystem/packages/automation/src/service.mjs) · [Test](../../ecosystem/packages/automation/test/automation.test.mjs) | Fixed |
| 02 | P1 | Content Importer | Preview and apply preparation read existing drafts in strict sequence, consuming the shared upstream deadline on larger sets. | Read in batches of five, settle the batch before reporting errors, and preserve source order. Apply still checks each destination immediately before its write. [Planner](../../ecosystem/packages/content-importer/src/import.mjs) · [Test](../../ecosystem/packages/content-importer/test/importer.test.mjs) | Fixed |
| 03 | P0 | Forms Builder | Concurrent connector processes could record a successful notification and then overwrite it with an older, slower failure. | Make recorded delivery success irreversible through the shared database update. The regression runs two connector instances against the same SQLite store. [Server](../../ecosystem/packages/forms-builder/src/server.mjs) · [Test](../../ecosystem/packages/forms-builder/test/forms.test.mjs) | Fixed |
| 04 | P1 | Lead Manager | Simultaneous retries of the same intake repeated CRM work before the lead receipt was committed. | Share the in-flight delivery after checking the durable request fingerprint. A second process still uses the original stable receiver event ID. [Intake](../../ecosystem/packages/lead-manager/src/leads.mjs) · [Test](../../ecosystem/packages/lead-manager/test/leads.test.mjs) | Fixed |
| 05 | P0 | Newsletter | Another worker could expire a still-leased send as its retry window closed. A local receipt write failure could also be misclassified as a delivery failure. | Honor the live lease until completion or expiry, and separate the provider result from persistence. Integration-style tests inject a failed receipt write and coordinate two workers at the deadline. Normalize supported string and object receipt forms before binding SQLite values. A latched background warning identifies unexpected processing failures without printing provider data. [Store](../../ecosystem/packages/newsletter/src/store.mjs) · [Server](../../ecosystem/packages/newsletter/src/server.mjs) · [Tests](../../ecosystem/packages/newsletter/test/newsletter.test.mjs) | Fixed |
| 06 | P0 | Payments | Refund forwarding continued even when delivery of the original payment receipt to Commerce failed. | Keep the successful refund in the durable outbox until Commerce acknowledges the payment as paid or in payment review. Verify both that the failed attempt sends no refund and that reconciliation then forwards the original receipt. [Service](../../ecosystem/packages/payments/src/service.mjs) · [Test](../../ecosystem/packages/payments/test/payments.test.mjs) | Fixed |
| 07 | P0 | Social Publisher | A local write error after the provider accepted a post entered the provider-failure handler. | Record the successful receipt outside the delivery catch. Recovery continues through the reviewed interrupted-delivery state. [Service](../../ecosystem/packages/social-publisher/src/service.mjs) · [Test](../../ecosystem/packages/social-publisher/test/social.test.mjs) | Fixed |
| 08 | P1 | Subscriptions | Admission counted distinct subscription keys and left the queue for a single key unbounded. | Count running and waiting operations together and return 503 at 128. Verify the bound on one reference and verify admission resumes when the queue drains. [Service](../../ecosystem/packages/subscriptions/src/service.mjs) · [Test](../../ecosystem/packages/subscriptions/test/subscriptions.test.mjs) | Fixed |
| 09 | P2 | Page Builder browser verification | The real Chromium case passed but its test processes remained open on macOS. | Close the test-owned stderr stream after Chromium exits. Both Node versions now report a passing case and exit normally. [Browser fixture](../../ecosystem/scripts/verify-page-builder-browser.test.mjs) | Fixed |

## Compatibility, recovery and security

Existing APIs, CLI commands, Ability descriptors, file formats, configuration and environment inputs, SQLite schema versions and provider idempotency keys remain compatible. A busy subscription worker returns the existing 503 status with the admission limit applied to actual operations. This preserves per-reference serialization. Worker result failures now follow the documented lease recovery path, and reconciliation keeps the dependent refund queued until its prerequisite is acknowledged. Neither action introduces a new provider capability. Forms continues to use the same signed, metadata-only notification body. The trust boundaries reviewed include the signed notification receiver, reviewed provider actions, native CMS write receipts and the read-only Ability bridge. No vulnerability requiring a security patch was confirmed in these paths. The tests use local fixtures and no live provider actions.

The review covered concurrency, request and output bounds, exception paths, close/retry behavior, native and portable agent entry points, dependency and archive manifests, operator documentation and regression gates. The changes limit retry and queue amplification without enlarging agent response schemas or introducing new dependencies. The existing acceptance workflow runs the added tests through the exact package receipts. No code removal was needed. No unresolved release blockers or mandatory sibling repository changes were found.

## Measurements

| Measure | Before | After |
| --- | --- | --- |
| Content Importer preview, 50 drafts, 3 ms simulated lookup latency | Median 197.34 ms, range 191.26–206.82 ms | Median 40.73 ms, range 37.82–44.50 ms |
| CRM calls for 10 overlapping copies of one lead intake | 10 | 1 |
| Total size of 50 candidate ZIPs | 1,042,642 bytes | 1,046,496 bytes |

The import benchmark ran on Node 26.12.1 using in-process connector fixtures, one warm-up pair and seven alternating timed pairs. Both variants issued 50 lookups and produced identical ordered plans. Peak outstanding reads moved from one to five. Both lead runs created one lead and one history row. Latency results apply to the simulated import workload. Peak resident memory and agent token usage were unmeasured. No runtime dependencies were added.

## Remaining work and cross-repository follow-ups

No release blocker or required sibling-repository change was identified.

## Verification

- `TMPDIR=/tmp node --test ecosystem/packages/{automation,content-importer,forms-builder,lead-manager,newsletter,payments,social-publisher,subscriptions}/test/*.test.mjs` passed all 64 tests on Node 26.12.1 and Node 24.22.1.
- `node ecosystem/scripts/certify.mjs --artifact-check --summary` certified 99 missions and verified all 90 candidate artifacts with zero invalid artifacts.
- Rebuilt eight changed packages with `npm --prefix ecosystem/packages/<slug> run package` and repinned their release receipts. `git diff --check` passed.
- Initial hosted run [49015422159](https://github.com/kujolang/cms/actions/runs/49015422159) caught a Newsletter adapter returning a structured receipt during the Online Magazine import. Separating storage errors exposed a previously masked SQLite binding failure. Commit `f864fbe` normalizes a bounded provider ID from a string or object before the persistent write. A regression verifies that an object receipt can be looked up by its matching outcome event. The external send remains separate from local persistence.
- `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed all 336 tests across 50 exact plugin ZIPs after the final Newsletter change.
- All 30 local native runtime smoke tests passed before the Newsletter receipt compatibility follow-up. After rebuilding Newsletter, its exact ZIP smoke and the affected Online Magazine composition passed again. Newsletter’s 12 focused tests also passed again on both Node versions.
- On both Node versions, `node --test ecosystem/scripts/verify-page-builder-browser.test.mjs` ran with local Chrome and Kujo. The Page Builder Chromium case initially completed its assertions but left both macOS Node 24 and Node 26 test children running. The browser fixture now closes its own Chromium stderr stream after the browser exits. The real browser case passed and both test processes exited normally on those same versions after the fix. No Page Builder package change was required.
- Hosted release evidence for the ending SHA is tracked in [CMS expansion acceptance run 49016842176](https://github.com/kujolang/cms/actions/runs/49016842176).
