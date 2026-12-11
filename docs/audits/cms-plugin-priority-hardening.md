# CMS plugin priority follow-up hardening

## Scope and baseline

This fix-mode review covers P01–P50 in `kujolang/cms` on `codex/cms-extension-ecosystem`. The packages are independently installed from ZIPs built in one repository. Baseline `5ab18296f0a258baf1958dd22bbaebd2d4ccb148` recorded the [previous source hardening pass](cms-plugin-codebase-hardening.md). The starting archive gate passed 298 tests out of all 50 pinned packages. This pass changed all 22 packages without code changes in that baseline pass and four additional packages. Verified source `764c1b2405a04fd61e9ad8d48302ec5ad4bee4d4`.

## Finding ledger

| ID | Priority | Evidence and impact | Implementation and status |
| --- | --- | --- | --- |
| A | P0 | A pending Page Builder open could replace another active draft or start a save with a different session. The Content Models file picker could similarly apply an older file after newer user changes. | `e630161` serializes open and save operations, locks workspace input during the load, and binds model imports to the current edit generation. Browser and content-model checks passed. |
| B | P0 | Out-of-order provider responses could substitute another Checkout or refund reference. Persisted Social Publisher requests were validated against the current clock before replay. | `f26b52b` verifies exact Stripe references and applies scheduling checks only to new social requests and edits. Added regressions cover mismatched receipts and elapsed replay windows. |
| C | P0 | Read boundaries admitted corrupt data or misclassified an upstream failure. Backup receipts could report a snapshot size captured before all checksum bytes were consumed. | `c50039f` and `e630161` bound imports and configurations, reject malformed SEO and model text, reject unexpected workflow/provider results, and count and verify snapshot bytes through the open file. `764c1b2` batches CLI directory iteration and ranks each retained candidate using its cached sort key. |
| D | P1 | Analytics capacity was checked separately from the write. Optional Search metrics could turn valid search results into failures. | `ff73f74` makes the Analytics cap authoritative in one SQLite statement and exposes optional-metrics incompleteness without discarding search results. Both regressions have focused tests. |
| E | P1 | Ambiguous filters, overstated pagination and damaged saved report dates could mislead operators. | `ff73f74` rejects these query or data shapes, corrects forward Activity Log navigation and review lookahead, and rejects missing RGB channels. `c50039f` marks incomplete donation reports at the offset ceiling. |
| F | P1 | A public directory scan could silently combine inconsistent pages, and opening one customer's order history could cancel unrelated reservations. | `33c4dcc` verifies directory page continuity and scopes reservation cleanup to the selected owner's current page. Both regression tests and native composition checks passed. |

## Compatibility and measurements

Routes, credentials, persistence schemas, and package versions remain compatible. Clients should use each documented filter once and retry reports that reject drifting source data. New response signals are additive, including `truncated` at the applicable report ceiling and `incomplete` after a Search metrics write failure in the running process. Operator-supplied configuration for Subscriptions, Donations, Agent Control Center, Forms Builder and Automation must be regular UTF-8 JSON in the 4 MiB bound. No live provider or production publishing operation was performed.

The exact candidate ZIPs grew from 1,025,376 to 1,030,706 bytes across the catalog, a 5,330-byte increase. The Backup & Restore inventory holds at most the requested top candidates while counting total matching names. On macOS 26.6.2 (x86-64) with Node 26.12.1, five alternating measured runs after warm-up used 20,000 synthetic filenames and a 20-item inventory. The same ordered receipts, total and truncation were returned. Median wall time was 270 ms at baseline and 254 ms after the change. Median maximum RSS was 57.4 MB and 56.3 MB respectively. This measures the CLI inventory and listing work with unverified fixtures.

## Checklist coverage

- Phases 0–2 and 10–11 used the package entry points, manifest receipts, current dependencies and existing API/CLI tests. Plugin-specific inspection is recorded below. This pass preserved independent ZIP installation and existing dependencies.
- Phases 3–4 and 6 covered directory retention, allocation, scoped commerce transactions, Search metrics failures and bounded configuration/report output. Resource effects are limited to the stated measurements and observable bounds. Index and provider latency and token costs were not benchmarked.
- Phases 5 and 15 checked agent-facing result completeness, replay handling, cursor contracts and the installed Ability/connector inventories. The pass kept tool registration and schemas stable.
- Phases 7–9 covered trusted routing, Unicode decoding, local files, persistence transitions, scoped reads and idempotency. Fixtures ran locally or under hosted acceptance. Documentation and regressions preserve the new error and pagination behavior.
- Phases 12–14 and 16–18 added focused source, browser and exact-archive verification. No uncertain compatibility code or shared backend components were removed. No cross-repository source changes are required.

## Per-plugin evidence

The priority column marks the 22 packages that had no code changes in the preceding pass.

| ID | Package | Priority group | Inspected boundary | Disposition | Exact ZIP tests |
| --- | --- | --- | --- | --- | ---: |
| P01 | [Content Blocks](../../ecosystem/packages/content-blocks) | — | Block nesting, media models and bounded CLI input | Reviewed existing checks. | 9 |
| P02 | [Page Builder](../../ecosystem/packages/page-builder) | Yes | Draft load, active session and autosave | Serialize opens and pause workspace edits until the active draft and session are ready. | 7 |
| P03 | [Custom Fields](../../ecosystem/packages/custom-fields) | — | Field coercion, date validation and relationship reads | Reviewed existing checks. | 11 |
| P04 | [Content Models](../../ecosystem/packages/content-models) | Yes | Asynchronous model file picker and current edit generation | Reject malformed UTF-8 and discard file reads superseded by later edits or imports. | 8 |
| P05 | [Editorial Workflow](../../ecosystem/packages/editorial-workflow) | Yes | Inbox, calendar and workflow read filters and CMS identity envelopes | Reject ambiguous filters and invalid success envelopes with the appropriate error status. | 12 |
| P06 | [Content Templates](../../ecosystem/packages/content-templates) | Yes | Templated metadata and typed field defaults | Enforce the default-string length after substitution. | 12 |
| P07 | [Media Manager](../../ecosystem/packages/media-manager) | — | Collection ownership, media byte limits and local payloads | Reviewed existing checks. | 4 |
| P08 | [Redirect Manager](../../ecosystem/packages/redirect-manager) | — | Bounded redirect frontend responses and reviewed rule imports | Reviewed existing checks. | 7 |
| P09 | [Localization](../../ecosystem/packages/localization) | — | Fallback graph, stable source paging and startup JSON | Reviewed existing checks. | 9 |
| P10 | [Content Importer](../../ecosystem/packages/content-importer) | Yes | Draft import request admission and body streaming | Reject oversized declared inputs and close the connection for oversized requests. | 5 |
| P11 | [SEO Toolkit](../../ecosystem/packages/seo-toolkit) | Yes | CMS SEO response, navigation and sitemap decoding | Reject malformed UTF-8 and cancel failed reads. | 10 |
| P12 | [Schema Builder](../../ecosystem/packages/schema-builder) | Yes | Nested JSON-LD arrays through the JavaScript API | Validate holes instead of producing null entries at serialization. | 12 |
| P13 | [Analytics](../../ecosystem/packages/analytics) | Yes | Daily write capacity for aggregate buckets | Enforce the 1,000-dimension cap atomically while still incrementing existing rows. | 8 |
| P14 | [Newsletter](../../ecosystem/packages/newsletter) | — | Audience retirement, provider receipts and campaign scope | Reviewed existing checks. | 9 |
| P15 | [Forms Builder](../../ecosystem/packages/forms-builder) | — | Operator-supplied newsletter and lead mappings | Require bounded UTF-8 JSON from a regular file at startup. | 7 |
| P16 | [Popup Builder](../../ecosystem/packages/popup-builder) | — | Promotion time, browser display caps and bounded startup configuration | Reviewed existing checks. | 4 |
| P17 | [Social Publisher](../../ecosystem/packages/social-publisher) | Yes | Persisted draft replay and scheduling admission | Allow matching replays outside the old scheduling window. Validate new and edited drafts normally. | 8 |
| P18 | [Search](../../ecosystem/packages/search) | Yes | Live result verification and optional SQLite metrics | Keep valid search results available when metrics fail. Warn and expose incomplete metrics. | 11 |
| P19 | [Campaign Manager](../../ecosystem/packages/campaign-manager) | Yes | Calendar dates in saved, scoped reports | Use the same real UTC calendar validation as live Analytics reports. | 7 |
| P20 | [Reviews & Testimonials](../../ecosystem/packages/reviews-testimonials) | Yes | Visitor page offsets, moderation pages and next links | Reject ambiguous offsets and advertise the next public page only after lookahead. | 5 |
| P21 | [Commerce](../../ecosystem/packages/commerce) | — | Reservation expiry while loading private history | Cancel expired holds on the requested page only. Preserve unrelated owners and pages. | 10 |
| P22 | [Payments](../../ecosystem/packages/payments) | Yes | Stripe Checkout and refund retrieval IDs | Bind each returned object to the exact requested ID and classify malformed currency evidence. | 8 |
| P23 | [Memberships](../../ecosystem/packages/memberships) | — | Granted resource projections and bounded inventory continuation | Reviewed existing checks. | 5 |
| P24 | [Subscriptions](../../ecosystem/packages/subscriptions) | Yes | Stripe checkout retrieval and plan configuration | Require the exact Checkout session ID and bound plan-file reads. | 6 |
| P25 | [Digital Downloads](../../ecosystem/packages/digital-downloads) | — | Private entitlements, file integrity and claim reuse | Reviewed existing checks. | 3 |
| P26 | [Discounts & Coupons](../../ecosystem/packages/discounts-coupons) | — | Coupon currency, quote versions and redemption reporting | Reviewed existing checks. | 4 |
| P27 | [Shipping](../../ecosystem/packages/shipping) | — | Scoped shipment reports and bounded rate configuration | Reviewed existing checks. | 4 |
| P28 | [Taxes](../../ecosystem/packages/taxes) | — | Tax report window, provider quote evidence and receipt bounds | Reviewed existing checks. | 6 |
| P29 | [Donations](../../ecosystem/packages/donations) | Yes | Private contribution history and startup campaign definitions | Report truncation when the offset cap blocks another page. Bound startup configuration. | 6 |
| P30 | [Affiliate Manager](../../ecosystem/packages/affiliate-manager) | — | Affiliate filters, program table and order receipt scoping | Reviewed existing checks. | 3 |
| P31 | [Bookings](../../ecosystem/packages/bookings) | — | Availability windows, operator offsets and transactional holds | Reviewed existing checks. | 8 |
| P32 | [Events](../../ecosystem/packages/events) | — | Roster segmentation, order receipts and event ticket association | Reviewed existing checks. | 5 |
| P33 | [Directories](../../ecosystem/packages/directories) | — | Published listing scan and page continuity | Reject changing totals, missing rows and duplicate IDs before reporting matches. | 5 |
| P34 | [CRM](../../ecosystem/packages/crm) | — | Owner scope, contact filters and durable receipts | Reviewed existing checks. | 4 |
| P35 | [Lead Manager](../../ecosystem/packages/lead-manager) | — | Operator-scoped leads and confirmed intake receipts | Reviewed existing checks. | 4 |
| P36 | [Learning Management](../../ecosystem/packages/learning-management) | — | Course access, historical attempt scope and CLI payload | Reviewed existing checks. | 4 |
| P37 | [Community](../../ecosystem/packages/community) | — | Group authorization and capped moderation queries | Reviewed existing checks. | 5 |
| P38 | [Comments](../../ecosystem/packages/comments) | Yes | Moderation state filters and continuation | Reject duplicate and unknown filters and distinguish the hard cap from complete results. | 4 |
| P39 | [Job Board](../../ecosystem/packages/job-board) | Yes | Public listing filters and protected applicant reports | Reject unsupported keys alongside duplicate filters. | 3 |
| P40 | [Client Portal](../../ecosystem/packages/client-portal) | — | Workspace response decoding, private files and protected cursors | Reviewed existing checks. | 4 |
| P41 | [Backup & Restore](../../ecosystem/packages/backup-restore) | Yes | Backup inventory ordering and snapshot byte evidence | Retain only the requested newest candidates and reject changes during hashing. | 1 |
| P42 | [Security Center](../../ecosystem/packages/security-center) | — | Anonymous probe results and protected activity evidence | Reviewed existing checks. | 5 |
| P43 | [Performance](../../ecosystem/packages/performance) | — | Performance probe policy and bounded profile input | Reviewed existing checks. | 5 |
| P44 | [Accessibility](../../ecosystem/packages/accessibility) | Yes | Contrast CLI input parsing | Reject missing RGB channels instead of substituting zero. | 6 |
| P45 | [Privacy Manager](../../ecosystem/packages/privacy-manager) | — | Privacy queue flags, export authorization and retention limits | Reviewed existing checks. | 6 |
| P46 | [Activity Log](../../ecosystem/packages/activity-log) | Yes | Forward browser paging and activity summaries | Continue forward using the returned checkpoint and report actual truncation. | 1 |
| P47 | [Automation](../../ecosystem/packages/automation) | — | Operator-supplied rule bundle and existing Dispatch recovery limits | Require bounded UTF-8 JSON from a regular rule file before startup. | 6 |
| P48 | [AI Editorial Assistant](../../ecosystem/packages/ai-editorial-assistant) | Yes | Completion envelope without response data | Return the established invalid-proposal error for bodyless provider success. | 7 |
| P49 | [Publishing House](../../ecosystem/packages/publishing-house) | — | Factory artifact integrity and persisted handoff evidence | Reviewed existing checks. | 3 |
| P50 | [Agent Control Center](../../ecosystem/packages/agent-control-center) | Yes | Operator registry file and bounded assignment projections | Require bounded UTF-8 JSON from a regular registry file before startup. | 5 |

## Verification receipt

| Check | Result |
| --- | --- |
| Baseline `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` | 50 ZIPs, 298 passing cases |
| Final `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` | 50 ZIPs, 311 passing cases |
| `node ecosystem/scripts/certify.mjs --summary` and `--artifact-check --summary` | 99 certified missions and 90 candidate archives, zero invalid |
| `node --test ecosystem/scripts/verify-{priority-plugin-boundaries,plugin-file-inputs}.test.mjs` | Four focused connector/CLI tests and 29 file input checks passed locally |
| `node --test ecosystem/scripts/verify-page-builder-browser.test.mjs` with local Chrome and Kujo | Browser fixture passed against the native CMS, including a deterministic overlapping-open regression |
| `node --test --test-concurrency=2 ecosystem/scripts/verify-directories.test.mjs ecosystem/scripts/verify-commerce.test.mjs ecosystem/scripts/verify-content-models.test.mjs` with local Kujo | Three native composition cases passed |
| `node --test --test-concurrency=2 --test-name-pattern='P05\|P15\|P20\|P24\|P29\|P39\|P40\|P46\|P47\|P50' ecosystem/scripts/verify-native-packages.mjs` with local Kujo | Nine selected native cases passed from exact ZIPs |
| [Hosted CMS expansion acceptance](https://github.com/kujolang/cms/actions/runs/48873951604) | Both jobs passed at `764c1b2`, including the exact ZIP gate, compatibility and composition checks, native archives and the core release gate. |

Remaining verification limits are live provider delivery, production deployment and workloads outside the sampled inventory. No further reproducible issue requiring an open release item was identified.
