# CMS plugin hardening for international inputs

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. Starting revision `939f3f649aad9df9574e039e30584d3c19dec121`. Verified source revision `6aadd72626a70e099d8b7e282e1fd13fa5cb77be`.

The 50 released packages support public sites, operators, integrators and CMS Ability callers. This pass examined each package in mission order, emphasizing cross-time-zone behavior, multilingual text, validated inputs, and bounded records and reports. Changes cover 16 plugins. The main integration boundaries are the native CMS, SQLite, packaged connectors, existing provider contracts, and the pinned Ability MCP bridge.

## Baseline

The previous hosted release was [48879049704](https://github.com/kujolang/cms/actions/runs/48879049704). At the starting revision, `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 318 cases from all 50 extracted ZIPs. Targeted baseline experiments found server-dependent local time parsing, a mismatch between visually identical database labels, and false equivalent full-text matches for the Hindi words tested.

## Plugin findings

A dash marks a reviewed boundary with its existing checks retained. The linked source identifies the boundary supporting each result. Implemented rows are high-confidence, verified findings.

| Mission | Plugin | Priority | Evidence | Result |
| --- | --- | --- | --- | --- |
| P01 | [Content Blocks](../../ecosystem/packages/content-blocks) | — | [src/blocks.mjs](../../ecosystem/packages/content-blocks/src/blocks.mjs) | Renderer validates dense arrays, nesting and typed media before writing markup. |
| P02 | [Page Builder](../../ecosystem/packages/page-builder) | — | [src/pages.mjs](../../ecosystem/packages/page-builder/src/pages.mjs) | Draft edits bind to the reviewed revision before saving and use the shared block contract. |
| P03 | [Custom Fields](../../ecosystem/packages/custom-fields) | — | [src/cms.mjs](../../ecosystem/packages/custom-fields/src/cms.mjs) | Relationship reads are bounded and scheduled publication requires public targets. |
| P04 | [Content Models](../../ecosystem/packages/content-models) | — | [src/models.mjs](../../ecosystem/packages/content-models/src/models.mjs) | Model changes reject drifting entry inventories before deciding what migration is required. |
| P05 | [Editorial Workflow](../../ecosystem/packages/editorial-workflow) | P0 | [src/workflow.mjs](../../ecosystem/packages/editorial-workflow/src/workflow.mjs) | Calendar dates and scheduled publication now reject invalid calendar dates and server-local times. The approved revision remains usable after a rejected request. |
| P06 | [Content Templates](../../ecosystem/packages/content-templates) | — | [src/cli.mjs](../../ecosystem/packages/content-templates/src/cli.mjs) | Listing sorts a bounded set of validated templates and file inputs stay capped. |
| P07 | [Media Manager](../../ecosystem/packages/media-manager) | P0 | [src/server.mjs](../../ecosystem/packages/media-manager/src/server.mjs) | Literal matching recognizes canonically equivalent labels. The page reports the continuation of the underlying CMS inventory even when the filtered result is empty. |
| P08 | [Redirect Manager](../../ecosystem/packages/redirect-manager) | — | [src/cli.mjs](../../ecosystem/packages/redirect-manager/src/cli.mjs) | CLI keeps bounded UTF-8 responses, exact CSV export bytes, and reviewed spreadsheet imports. |
| P09 | [Localization](../../ecosystem/packages/localization) | — | [src/server.mjs](../../ecosystem/packages/localization/src/server.mjs) | The locale projection requires ordered entry IDs and a continuation cursor tied to the last returned entry. |
| P10 | [Content Importer](../../ecosystem/packages/content-importer) | — | [src/server.mjs](../../ecosystem/packages/content-importer/src/server.mjs) | Staging uses a shared deadline, bounded input and verified CMS identities for draft writes. |
| P11 | [SEO Toolkit](../../ecosystem/packages/seo-toolkit) | P0 | [src/index.mjs](../../ecosystem/packages/seo-toolkit/src/index.mjs) | Canonically equivalent metadata counts as a duplicate and related-page suggestions keep meaningful marks inside words. |
| P12 | [Schema Builder](../../ecosystem/packages/schema-builder) | — | [src/index.mjs](../../ecosystem/packages/schema-builder/src/index.mjs) | Structured dates validate both calendar and ordering. JSON-LD serialization retains its local escaping boundary. |
| P13 | [Analytics](../../ecosystem/packages/analytics) | — | [src/server.mjs](../../ecosystem/packages/analytics/src/server.mjs) | Configured dimensions, daily cardinality limits and UTC breakdowns keep report inputs and output bounded. |
| P14 | [Newsletter](../../ecosystem/packages/newsletter) | P0 | [src/store.mjs](../../ecosystem/packages/newsletter/src/store.mjs) | Scheduled sends require an explicit time zone and a real calendar date before an audience is queued. |
| P15 | [Forms Builder](../../ecosystem/packages/forms-builder) | P0 | [src/form.mjs](../../ecosystem/packages/forms-builder/src/form.mjs) | Array holes in authored field and select lists are validated before publication or serialization. |
| P16 | [Popup Builder](../../ecosystem/packages/popup-builder) | — | [src/config.mjs](../../ecosystem/packages/popup-builder/src/config.mjs) | Promotion rules validate route inclusion and exclusion, timing and consent caps before browser use. |
| P17 | [Social Publisher](../../ecosystem/packages/social-publisher) | — | [src/contracts.mjs](../../ecosystem/packages/social-publisher/src/contracts.mjs) | Drafts already require canonical UTC delivery instants and reviewed positive revisions before dispatch. |
| P18 | [Search](../../ecosystem/packages/search) | P0 | [src/index.mjs](../../ecosystem/packages/search/src/index.mjs) | Full-text indexing distinguishes meaningful marks in Hindi while retaining Latin accent tolerance. |
| P19 | [Campaign Manager](../../ecosystem/packages/campaign-manager) | — | [src/analytics.mjs](../../ecosystem/packages/campaign-manager/src/analytics.mjs) | Campaign reports validate each date and compare the returned row totals with the aggregate. |
| P20 | [Reviews & Testimonials](../../ecosystem/packages/reviews-testimonials) | — | [src/server.mjs](../../ecosystem/packages/reviews-testimonials/src/server.mjs) | Moderation distinguishes note history and verdicts from separately projected public reviews. |
| P21 | [Commerce](../../ecosystem/packages/commerce) | — | [src/orders.mjs](../../ecosystem/packages/commerce/src/orders.mjs) | Reservation expiry and stock transitions use persisted order state before returning a receipt. |
| P22 | [Payments](../../ecosystem/packages/payments) | — | [src/service.mjs](../../ecosystem/packages/payments/src/service.mjs) | Delivery reconciliation binds provider receipts to expected order, currency and amounts. |
| P23 | [Memberships](../../ecosystem/packages/memberships) | P0 | [src/memberships.mjs](../../ecosystem/packages/memberships/src/memberships.mjs) | Resource titles use canonical Unicode matching while query scope still excludes private resource body text. |
| P24 | [Subscriptions](../../ecosystem/packages/subscriptions) | — | [src/provider.mjs](../../ecosystem/packages/subscriptions/src/provider.mjs) | Provider snapshots validate subscription periods and the service scopes updates to configured plans. |
| P25 | [Digital Downloads](../../ecosystem/packages/digital-downloads) | — | [src/server.mjs](../../ecosystem/packages/digital-downloads/src/server.mjs) | Verified paid-order identities and positive integer quantities gate delivery of pinned private bytes. |
| P26 | [Discounts & Coupons](../../ecosystem/packages/discounts-coupons) | — | [src/discounts.mjs](../../ecosystem/packages/discounts-coupons/src/discounts.mjs) | Redemptions replay by normalized order and reviewed coupon version. Currency declarations and eligible items are validated. |
| P27 | [Shipping](../../ecosystem/packages/shipping) | — | [src/fulfillment.mjs](../../ecosystem/packages/shipping/src/fulfillment.mjs) | Scoped fulfillment queues disclose when matches remain beyond their permitted offset. |
| P28 | [Taxes](../../ecosystem/packages/taxes) | — | [src/records.mjs](../../ecosystem/packages/taxes/src/records.mjs) | Reconciliation preserves immutable quote fingerprints, separates currencies and reports the offset ceiling. |
| P29 | [Donations](../../ecosystem/packages/donations) | — | [src/store.mjs](../../ecosystem/packages/donations/src/store.mjs) | Recurring invoice evidence retains idempotency and identifies overlapping invoice periods. |
| P30 | [Affiliate Manager](../../ecosystem/packages/affiliate-manager) | P0 | [src/server.mjs](../../ecosystem/packages/affiliate-manager/src/server.mjs) | Report dates parse predictably across deployment time zones. Invalid local or impossible instants are rejected before querying. |
| P31 | [Bookings](../../ecosystem/packages/bookings) | P0 | [src/server.mjs](../../ecosystem/packages/bookings/src/server.mjs) | Shift windows accept ISO dates or explicitly zoned times and reject impossible calendar dates. |
| P32 | [Events](../../ecosystem/packages/events) | P0 | [src/server.mjs](../../ecosystem/packages/events/src/server.mjs) | Invalid dates and inconsistent CMS schedule pages cannot appear as an empty calendar. Overlap uses a half-open range and simultaneous starts sort by ID. |
| P33 | [Directories](../../ecosystem/packages/directories) | P0 | [src/index.mjs](../../ecosystem/packages/directories/src/index.mjs) | Directory search preserves meaning-changing marks outside Latin script while retaining accented Latin matches. Sparse taxonomy IDs fail validation. |
| P34 | [CRM](../../ecosystem/packages/crm) | P0 | [src/crm.mjs](../../ecosystem/packages/crm/src/crm.mjs) | Name queries match canonically equivalent spellings inside the existing ownership scope, including counts. |
| P35 | [Lead Manager](../../ecosystem/packages/lead-manager) | P0 | [src/leads.mjs](../../ecosystem/packages/lead-manager/src/leads.mjs) | Follow-up dates accept valid UTC calendar days and explicit offsets. Impossible dates and ambiguous local times fail before a note or state update. |
| P36 | [Learning Management](../../ecosystem/packages/learning-management) | — | [src/learning.mjs](../../ecosystem/packages/learning-management/src/learning.mjs) | Attempts remain scoped to learner and course with a bounded interval for repeat submissions and explicit pagination. |
| P37 | [Community](../../ecosystem/packages/community) | P0 | [src/community.mjs](../../ecosystem/packages/community/src/community.mjs) | Discussion title matching recognizes canonically equivalent spelling and keeps existing visibility and membership filters. |
| P38 | [Comments](../../ecosystem/packages/comments) | — | [src/comments.mjs](../../ecosystem/packages/comments/src/comments.mjs) | Thread projections require approved parents and retain entry-scoped moderation and retention. |
| P39 | [Job Board](../../ecosystem/packages/job-board) | P0 | [src/server.mjs](../../ecosystem/packages/job-board/src/server.mjs) | Job title, employer and location matching recognize canonically equivalent spelling while preserving the authored listing. |
| P40 | [Client Portal](../../ecosystem/packages/client-portal) | — | [src/files.mjs](../../ecosystem/packages/client-portal/src/files.mjs) | Private attachment reads verify owner access, exact file size and checksum. |
| P41 | [Backup & Restore](../../ecosystem/packages/backup-restore) | — | [src/cli.mjs](../../ecosystem/packages/backup-restore/src/cli.mjs) | Inventory retains bounded candidates and guards snapshot hashing against byte-count drift. |
| P42 | [Security Center](../../ecosystem/packages/security-center) | — | [src/review.mjs](../../ecosystem/packages/security-center/src/review.mjs) | Dependency evidence requires strict UTC calendar timestamps and stale or future evidence is surfaced. |
| P43 | [Performance](../../ecosystem/packages/performance) | — | [src/measure.mjs](../../ecosystem/packages/performance/src/measure.mjs) | Observations preserve transport failure and response-size evidence with bounded response streams. |
| P44 | [Accessibility](../../ecosystem/packages/accessibility) | — | [src/index.mjs](../../ecosystem/packages/accessibility/src/index.mjs) | Contrast and document checks produce deterministic, advisory findings with bounded document traversal. |
| P45 | [Privacy Manager](../../ecosystem/packages/privacy-manager) | — | [src/privacy.mjs](../../ecosystem/packages/privacy-manager/src/privacy.mjs) | Queue pagination scopes the subject and uses both chronological and stable ID ordering. |
| P46 | [Activity Log](../../ecosystem/packages/activity-log) | — | [src/audit.mjs](../../ecosystem/packages/activity-log/src/audit.mjs) | Checkpoints and actor pseudonyms support repeatable scoped reads without returning raw credential values. |
| P47 | [Automation](../../ecosystem/packages/automation) | — | [src/service.mjs](../../ecosystem/packages/automation/src/service.mjs) | Operator and worker paths retain queued state, history and native revision checks around effects. |
| P48 | [AI Editorial Assistant](../../ecosystem/packages/ai-editorial-assistant) | — | [src/proposals.mjs](../../ecosystem/packages/ai-editorial-assistant/src/proposals.mjs) | Source references, prompt digest and grounded line ranges bind proposals to reviewed evidence. |
| P49 | [Publishing House](../../ecosystem/packages/publishing-house) | — | [src/handoffs.mjs](../../ecosystem/packages/publishing-house/src/handoffs.mjs) | Handoff reconciliation checks ordered legacy evidence and binds a private draft to the reviewed Factory receipt. |
| P50 | [Agent Control Center](../../ecosystem/packages/agent-control-center) | P0 | [src/server.mjs](../../ecosystem/packages/agent-control-center/src/server.mjs) | Assignment label search recognizes canonical equivalence within the current operator's registered scopes. |

## Implemented changes and compatibility

- The six independently installable date consumers ship the same parser. Report windows and lead follow-ups accept a real ISO calendar day as midnight UTC or a timestamp with an explicit offset. Newsletter sends and Editorial Workflow publication require a timestamp with a time zone. Previously accepted server-local and impossible times now return 400. Existing stored dates keep their representation. The shared fixture exercises leap dates, offsets, timezone-less input, and date-only operation boundaries.
- CRM, Community, Memberships, Media Manager, Job Board, and Agent Control Center compare canonically equivalent labels, case-insensitively. The output retains authored strings. Search and Directories preserve non-Latin word marks and retain Latin accent tolerance. SEO Toolkit applies canonical equivalence to duplicate analysis and keeps marks with the related-page words they modify.
- Media Manager returns an additive `next_offset` and adds `truncated: true` when matches may remain outside its scan ceiling. Callers should follow the native offset even when the filtered page is empty. Inconsistent native media pages and event schedule data return 503. Event windows use an exclusive upper and lower overlap boundary, with stable ID ordering on ties.
- Forms Builder rejects missing authored field or choice positions before normalized data is stored. Existing valid API, CLI, configuration and package formats remain compatible. The date correction applies equally to CLI callers and to integrations sending those inputs. No dependency or CMS Ability schema changes were required.

## Performance and resources

The combined size of the 50 ZIPs went from 1,034,334 bytes to 1,039,430 bytes, a 5,096-byte increase. Date parsing and normalized title matching remain bounded by the existing request and result limits. The three SQLite-backed literal searches normalize the query once and normalize stored titles or names during filtering. This supports existing databases without a migration.

A targeted local SQLite benchmark on x64 with Node 26.12.1 scanned 20,000 synthetic labels using `instr(lower(name),lower(?))` and `instr(search_key(name),?)`. The table used `Harbor member <id>` at every 33rd row and `Été cohort <id>` otherwise. Both variants returned the same ordered 606 rows for `harbor`. After five warm-up comparisons, 21 timed samples per variant alternated execution order. The median moved from 6.51 ms to 28.32 ms, with ranges of 6.05–7.15 ms and 26.53–30.54 ms. The equivalent decomposed accent query went from zero to 19,394 correct rows. The measurement isolates text comparison and is separate from end-to-end route latency.

## Security, agent tools and follow-ups

The reviewed implementations retain private session scope, mutation approval, receipt/replay checks, bounded input, and distinction between public projections and private reports. The media continuation flag makes empty pages actionable through the existing API and CLI. Existing artifact validation, exact archive verification and focused input regressions serve as release checks. No unresolved P0, P1, or P2 issues were confirmed in this pass. There are no required changes in another repository.

## Exact ZIP and catalog verification

- `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 323 cases from all 50 exact plugin ZIPs.
- `node ecosystem/scripts/certify.mjs --artifact-check --summary` certified 99 missions and verified 90 artifacts with zero invalid entries.
- Rebuilt all 16 changed plugin candidates with `npm --prefix ecosystem/packages/<slug> run package` and updated their detached receipts. `git diff --check` passed.

## Native CMS, CLI, browser and MCP verification

- `TZ=America/Los_Angeles TMPDIR=/tmp node --test ecosystem/scripts/verify-plugin-locale-inputs.test.mjs ecosystem/packages/{affiliate-manager,agent-control-center,bookings,community,crm,directories,editorial-workflow,events,forms-builder,job-board,lead-manager,media-manager,memberships,newsletter,search,seo-toolkit}/test/*.test.mjs` passed all 109 cases. `TZ=Asia/Kolkata TMPDIR=/tmp node --test ecosystem/scripts/verify-plugin-locale-inputs.test.mjs` passed the same four cross-package input cases with a different host time zone.
- `TMPDIR=/tmp node --test --test-concurrency=2 ecosystem/deployment/*.test.mjs ecosystem/blueprints/installer.test.mjs ecosystem/scripts/*.test.mjs` passed all 162 cases with local Kujo 1.10.0, Node 26.12.1, Chromium, the retained Factory fixture, and the Ability MCP bridge pinned by acceptance.
- `TMPDIR=/tmp node --test --test-concurrency=2 ecosystem/scripts/verify-native-packages.mjs` passed all 30 native package cases.

## Hosted release acceptance

[CMS expansion acceptance 48989625232](https://github.com/kujolang/cms/actions/runs/48989625232) passed both the component-and-CMS job and the native core release gate. The source commits are `975b471`, `3c92721` and `6aadd72`.
