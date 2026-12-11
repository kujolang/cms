# CMS plugin hardening follow-up

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. Baseline `fd707cd4d8138953db1300a1336d9b972c84fc7f`. Verified source revision `dd76e5eeea43f477e28c18fdd2f105fbf34d4fb9`.

The pass started with the 24 plugins whose previous review entry reported no fresh fixes. It covered all 50 packages and changed 26 of them, including 21 from that initial group. The source review followed the plugin entry points through validation, state and integration boundaries. Native CMS and SQLite are the main runtime dependencies. Commerce, Auth, Analytics and Publishing House Factory are important upstream contracts. The acceptance tests exercise packaged connectors, the CMS API, CLI, Ability MCP and browser workflows.

## Baseline

`TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 311 tests in 50 exact ZIPs before changes. The previous hosted acceptance run was [48873951604](https://github.com/kujolang/cms/actions/runs/48873951604).

## Plugin findings

The first group is the requested priority set. Each implementation link identifies the boundary reviewed. A dash means the review found no additional actionable defect in that boundary. For changed rows, the paragraph and implementation link record the symptom, fix and affected contract.

### Priority 24

| ID | Plugin | Priority | Implementation | Result |
| --- | --- | --- | --- | --- |
| P01 | [Content Blocks](../../ecosystem/packages/content-blocks) | P0 | [src/blocks.mjs](../../ecosystem/packages/content-blocks/src/blocks.mjs) | Dense block validation now rejects missing array entries before JSON serialization or rendering. |
| P03 | [Custom Fields](../../ecosystem/packages/custom-fields) | P0 | [src/fields.mjs](../../ecosystem/packages/custom-fields/src/fields.mjs) | Field choices, multi-select values and repeater rows reject sparse JavaScript arrays. |
| P07 | [Media Manager](../../ecosystem/packages/media-manager) | P0 | [src/server.mjs](../../ecosystem/packages/media-manager/src/server.mjs) | Listing and usage requests reject unknown or duplicate filters. Collection deletion requires one decimal compare-and-set version. |
| P08 | [Redirect Manager](../../ecosystem/packages/redirect-manager) | P1 | [src/cli.mjs](../../ecosystem/packages/redirect-manager/src/cli.mjs) | The CLI bounds decoded replies, rejects malformed UTF-8 and preserves bytes for a valid CSV export. |
| P09 | [Localization](../../ecosystem/packages/localization) | P0 | [src/server.mjs](../../ecosystem/packages/localization/src/server.mjs) | Resolution rejects ambiguous filters. Public and editorial projection require ordered CMS IDs and a continuation cursor that names the last returned entry. |
| P14 | [Newsletter](../../ecosystem/packages/newsletter) | P0 | [src/server.mjs](../../ecosystem/packages/newsletter/src/server.mjs) | Confirmation and unsubscribe landing pages require exactly one token before rendering a POST form. |
| P16 | [Popup Builder](../../ecosystem/packages/popup-builder) | P0 | [src/config.mjs](../../ecosystem/packages/popup-builder/src/config.mjs) | Promotion and targeting arrays reject missing items, including holes in allow and exclude lists. |
| P23 | [Memberships](../../ecosystem/packages/memberships) | — | [src/memberships.mjs](../../ecosystem/packages/memberships/src/memberships.mjs) | Effective tiers use current grants and subscriptions independently of the capped account history. Resource visibility is evaluated against those tiers. |
| P25 | [Digital Downloads](../../ecosystem/packages/digital-downloads) | P0 | [src/server.mjs](../../ecosystem/packages/digital-downloads/src/server.mjs) | Access checks ignore missing line records and require a positive integer quantity on a matching paid order line. |
| P26 | [Discounts & Coupons](../../ecosystem/packages/discounts-coupons) | P0 | [src/discounts.mjs](../../ecosystem/packages/discounts-coupons/src/discounts.mjs) | Coupon definitions reject sparse currency and SKU arrays. Receipt replay still binds the normalized order and coupon version. |
| P27 | [Shipping](../../ecosystem/packages/shipping) | P0 | [src/server.mjs](../../ecosystem/packages/shipping/src/server.mjs), [src/fulfillment.mjs](../../ecosystem/packages/shipping/src/fulfillment.mjs) | Shipment queue rejects unknown or repeated selectors and reports a reached offset ceiling when matches remain. |
| P28 | [Taxes](../../ecosystem/packages/taxes) | P0 | [src/server.mjs](../../ecosystem/packages/taxes/src/server.mjs), [src/records.mjs](../../ecosystem/packages/taxes/src/records.mjs) | Receipt history rejects ambiguous reports and distinguishes an exhausted result from a reached offset ceiling. A regression seeds 50,002 receipts. |
| P30 | [Affiliate Manager](../../ecosystem/packages/affiliate-manager) | — | [src/server.mjs](../../ecosystem/packages/affiliate-manager/src/server.mjs) | Conversion checks require the correct verified Commerce receipt. Reporting scopes the time window, payout state and currency filters. |
| P31 | [Bookings](../../ecosystem/packages/bookings) | P0 | [src/server.mjs](../../ecosystem/packages/bookings/src/server.mjs), [src/store.mjs](../../ecosystem/packages/bookings/src/store.mjs) | Availability, cancellation links and operator shift reports require unambiguous selectors. Shift pages disclose incomplete coverage at the offset ceiling. |
| P32 | [Events](../../ecosystem/packages/events) | P0 | [src/server.mjs](../../ecosystem/packages/events/src/server.mjs), [src/events.mjs](../../ecosystem/packages/events/src/events.mjs) | Public schedule dates and protected roster filters reject duplicates. Roster pages disclose incomplete coverage at the offset ceiling. |
| P34 | [CRM](../../ecosystem/packages/crm) | P0 | [src/server.mjs](../../ecosystem/packages/crm/src/server.mjs) | Contacts refuse ambiguous single-valued report filters and continue to accept repeated distinct tags. |
| P35 | [Lead Manager](../../ecosystem/packages/lead-manager) | P0 | [src/server.mjs](../../ecosystem/packages/lead-manager/src/server.mjs) | Lead queue rejects ambiguous cursor, source, assignment and follow-up selectors before querying. |
| P36 | [Learning Management](../../ecosystem/packages/learning-management) | P0 | [src/server.mjs](../../ecosystem/packages/learning-management/src/server.mjs), [src/learning.mjs](../../ecosystem/packages/learning-management/src/learning.mjs) | Attempt history rejects unknown or duplicate selectors and marks undisplayed matches when the offset ceiling is reached. |
| P37 | [Community](../../ecosystem/packages/community) | P0 | [src/community.mjs](../../ecosystem/packages/community/src/community.mjs) | Thread pages disclose undisplayed results when a requested offset reaches the supported ceiling. |
| P40 | [Client Portal](../../ecosystem/packages/client-portal) | — | [src/files.mjs](../../ecosystem/packages/client-portal/src/files.mjs), [src/workspace.mjs](../../ecosystem/packages/client-portal/src/workspace.mjs) | File delivery checks private ownership, stable byte count and checksum. Browser workspace filters keep independent validated cursors. |
| P42 | [Security Center](../../ecosystem/packages/security-center) | P0 | [src/review.mjs](../../ecosystem/packages/security-center/src/review.mjs) | Dependency evidence requires a real UTC calendar instant and role review rejects missing permission entries. |
| P43 | [Performance](../../ecosystem/packages/performance) | P1 | [src/measure.mjs](../../ecosystem/packages/performance/src/measure.mjs) | A capped measurement retains its observed size violation if stream cancellation fails and always releases the reader. |
| P45 | [Privacy Manager](../../ecosystem/packages/privacy-manager) | P0 | [src/server.mjs](../../ecosystem/packages/privacy-manager/src/server.mjs) | Audit and requests reject unknown filter names. The request queue retains its stable chronological cursor and comparison rules. |
| P49 | [Publishing House](../../ecosystem/packages/publishing-house) | P0 | [src/handoffs.mjs](../../ecosystem/packages/publishing-house/src/handoffs.mjs) | Legacy draft migration verifies continuation against its last inspected ID before adopting or creating a receipt. |

### Remaining 26

| ID | Plugin | Priority | Implementation | Result |
| --- | --- | --- | --- | --- |
| P02 | [Page Builder](../../ecosystem/packages/page-builder) | P0 | [public/blocks.mjs](../../ecosystem/packages/page-builder/public/blocks.mjs) | The editor preview uses the same dense block validation as the server-rendered block format. |
| P04 | [Content Models](../../ecosystem/packages/content-models) | P0 | [src/fields.mjs](../../ecosystem/packages/content-models/src/fields.mjs) | Model validation shares the Custom Fields contract and rejects incomplete field arrays. |
| P05 | [Editorial Workflow](../../ecosystem/packages/editorial-workflow) | — | [src/server.mjs](../../ecosystem/packages/editorial-workflow/src/server.mjs) | Inbox, calendar and approval reads validate query filters. Existing cases cover malformed identity envelopes and assignment scope. |
| P06 | [Content Templates](../../ecosystem/packages/content-templates) | P1 | [src/cli.mjs](../../ecosystem/packages/content-templates/src/cli.mjs) | The inventory streams directory entries, keeps at most 100 names and validates listed template metadata. |
| P10 | [Content Importer](../../ecosystem/packages/content-importer) | — | [src/server.mjs](../../ecosystem/packages/content-importer/src/server.mjs) | Imports retain bounded staging, verified type references and connection closure on oversized input. |
| P11 | [SEO Toolkit](../../ecosystem/packages/seo-toolkit) | — | [src/discovery.mjs](../../ecosystem/packages/seo-toolkit/src/discovery.mjs) | Public discovery limits linked reads and validates eligible CMS entry IDs before auditing links. |
| P12 | [Schema Builder](../../ecosystem/packages/schema-builder) | — | [src/index.mjs](../../ecosystem/packages/schema-builder/src/index.mjs) | Structured data checks scalar values, real calendar dates and supported schema types before rendering. |
| P13 | [Analytics](../../ecosystem/packages/analytics) | — | [src/server.mjs](../../ecosystem/packages/analytics/src/server.mjs) | Breakdown filters validate configured dimensions and preserve deterministic UTC day ordering and bounded output. |
| P15 | [Forms Builder](../../ecosystem/packages/forms-builder) | — | [src/server.mjs](../../ecosystem/packages/forms-builder/src/server.mjs) | The inbox validates report filters and discloses truncated pages. Retention and integration notifications retain separate credentials and bounded data. |
| P17 | [Social Publisher](../../ecosystem/packages/social-publisher) | — | [src/server.mjs](../../ecosystem/packages/social-publisher/src/server.mjs) | Private queues validate status, scope and pagination. Provider and CMS response readers bound external bytes. |
| P18 | [Search](../../ecosystem/packages/search) | — | [src/index.mjs](../../ecosystem/packages/search/src/index.mjs) | Search validates projected record identities and reports incomplete inventory to evaluation callers. |
| P19 | [Campaign Manager](../../ecosystem/packages/campaign-manager) | — | [src/analytics.mjs](../../ecosystem/packages/campaign-manager/src/analytics.mjs) | Campaign rollups verify the Analytics date window and reject incomplete daily breakdowns. |
| P20 | [Reviews & Testimonials](../../ecosystem/packages/reviews-testimonials) | — | [src/server.mjs](../../ecosystem/packages/reviews-testimonials/src/server.mjs) | Moderation uses filtered pagination with truncation. Public projection and receipt processing keep separate data boundaries. |
| P21 | [Commerce](../../ecosystem/packages/commerce) | P0 | [src/server.mjs](../../ecosystem/packages/commerce/src/server.mjs) | Product listing and buyer order history reject duplicate offsets and unsupported query parameters. |
| P22 | [Payments](../../ecosystem/packages/payments) | — | [src/server.mjs](../../ecosystem/packages/payments/src/server.mjs) | Reconciliation validates repeated filters, date windows and transaction identifiers before querying. Webhook processing and operator credentials are separate. |
| P24 | [Subscriptions](../../ecosystem/packages/subscriptions) | — | [src/server.mjs](../../ecosystem/packages/subscriptions/src/server.mjs) | Pending entitlement reports validate filters and distinguish grants from revocations. Durable provider state retains replay handling. |
| P29 | [Donations](../../ecosystem/packages/donations) | — | [src/server.mjs](../../ecosystem/packages/donations/src/server.mjs) | Donation reporting validates structured filters and selects private invoice metadata through its existing credential boundary. |
| P33 | [Directories](../../ecosystem/packages/directories) | — | [src/index.mjs](../../ecosystem/packages/directories/src/index.mjs) | Directory listing keeps projections and sorting deterministic, validates field filters and detects unstable inventory in the CLI path. |
| P38 | [Comments](../../ecosystem/packages/comments) | — | [src/comments.mjs](../../ecosystem/packages/comments/src/comments.mjs) | Moderation retains scoped access, ancestry, retention checks and explicit truncation at its reporting ceiling. |
| P39 | [Job Board](../../ecosystem/packages/job-board) | — | [src/jobs.mjs](../../ecosystem/packages/job-board/src/jobs.mjs) | Applicant reads check per-job scope. The page span covers the existing 3,000-active-applicant limit per job. |
| P41 | [Backup & Restore](../../ecosystem/packages/backup-restore) | — | [src/cli.mjs](../../ecosystem/packages/backup-restore/src/cli.mjs) | Inventory streams directory batches and bounds retained candidates. Verified snapshot reads confirm the actual hashed byte count. |
| P44 | [Accessibility](../../ecosystem/packages/accessibility) | — | [src/index.mjs](../../ecosystem/packages/accessibility/src/index.mjs) | Contrast, keyboard alternatives and document-language advisory checks retain deterministic local output. CLI report input stays bounded. |
| P46 | [Activity Log](../../ecosystem/packages/activity-log) | — | [src/audit.mjs](../../ecosystem/packages/activity-log/src/audit.mjs) | Scoped audit projections use stable checkpoint ordering and aggregate pseudonymous actor IDs without raw credentials. |
| P47 | [Automation](../../ecosystem/packages/automation) | P0 | [src/server.mjs](../../ecosystem/packages/automation/src/server.mjs) | The run queue rejects misspelled selectors as well as duplicate values. Existing pagination discloses a reached ceiling. |
| P48 | [AI Editorial Assistant](../../ecosystem/packages/ai-editorial-assistant) | — | [src/proposals.mjs](../../ecosystem/packages/ai-editorial-assistant/src/proposals.mjs) | Source fetches are bounded by cited IDs. Candidate evidence refers to reviewed source identities and line ranges. |
| P50 | [Agent Control Center](../../ecosystem/packages/agent-control-center) | — | [src/server.mjs](../../ecosystem/packages/agent-control-center/src/server.mjs), [src/evidence.mjs](../../ecosystem/packages/agent-control-center/src/evidence.mjs) | Approval reads scope the actor and validate declared capabilities. Evidence queries retain bounded pages and separate projections. |

## Changes and compatibility

- Reports and guarded reads now reject ambiguous parameters with HTTP 400. CRM still accepts distinct repeated `tags`. Event listing, booking availability and public confirmation links continue accepting unrelated attribution parameters. Six reports return `truncated: true` only when more matches exist beyond their supported offsets. The Taxes regression uses 50,002 stored receipts to exercise both a genuine terminal page and the offset ceiling.
- Block, field, promotion and coupon validators reject incomplete authored arrays. Content Blocks and Page Builder share the validation behavior. Custom Fields and Content Models implement the same typed-field contract. The downloadable file entitlement continues to use the verified paid order with the expected ID and now requires a numeric positive integer on its matching line.
- Localization and Publishing House compare a continuing cursor against the last selected CMS ID. Invalid or out-of-order evidence returns an error before publishing a projection or creating a draft receipt. The Publishing House unit case exercises a drifting cursor, and the local native fixture verifies the pinned Factory pack, creates one private CMS draft, and reconciles the renamed draft.
- Bounded CLI responses and template inventories preserve valid export and metadata output. Performance preserves a measured size violation even if the response stream has already closed during cancellation. Security Center checks calendar validity for supplied dependency evidence.
- Successful response fields remain compatible. The new pagination flag is additive. Existing configuration, release schema, dependency versions, and environment inputs are retained. Correctly formed CLI requests keep their outputs.

## Performance and efficiency

The combined size of the 50 pinned ZIPs changed from 1,030,706 bytes to 1,034,334 bytes, a 3,628-byte increase. Redirect Manager reads decoded responses up to 256 KiB for normal replies or 5,155,022 bytes for a successful export, derived from 5,000 rows with two 512-byte canonical paths. Content Templates retains at most 100 candidate entries in its CLI inventory, then validates and sorts the bounded set. The streaming and pagination regressions assert the resource ceilings and terminal behavior. No end-to-end latency or RSS estimate is reported.

## Security and remaining work

Reviewed connector authority, report and receipt scoping, user-visible projections, private file paths and integrity, version guards, and provider response boundaries. Regression evidence uses local fixtures and malformed data contracts, alongside native CMS and pinned archive checks. The findings table records the implemented defects. This pass identified no unresolved issues or cross-repository changes that require action.

## Exact ZIP and catalog verification

- `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 318 tests across all 50 extracted candidate ZIPs. This includes seven new assertions organized as individual test cases and revisions to existing regression cases.
- `node ecosystem/scripts/certify.mjs --artifact-check --summary` certified 99 missions and checked 90 candidate artifacts with zero invalid entries. The candidates include 50 plugins, 30 themes and 10 blueprints.
- `git diff --check` passed throughout. The source changes and matching pins are in `85cd76d`, `165e703` and `dd76e5e`.

## Native CMS and connector verification

- `TMPDIR=/tmp KUJO_BIN=/Users/robertdevore/.local/bin/kujo node --test --test-concurrency=1 ecosystem/scripts/verify-{priority-plugin-boundaries,clothing-store,commerce,taxes,nonprofit,home-services,online-course,forms-newsletter}.test.mjs` passed all 13 cases with the local Kujo 1.10.0 runtime.
- `TMPDIR=/tmp KUJO_BIN=/Users/robertdevore/.local/bin/kujo node --test --test-concurrency=1 ecosystem/scripts/verify-{localization-editorial,localization-seo}.test.mjs` passed both exact Localization composition cases.
- `TMPDIR=/tmp KUJO_BIN=/Users/robertdevore/.local/bin/kujo CMS_PUBLISHING_FACTORY_FIXTURE=/Users/robertdevore/2026/Kujolang/kujo-repos/publishing-house-factory node --test ecosystem/scripts/verify-publishing-house.test.mjs` passed with the retained Factory fixture at `639b6c31f5d3eb171246f324a82d96fbe5c960ff`.
- The first local composition attempt aborted in Node 26.12.1 during fixture startup because Kujo was unavailable on the shell path. Setting the explicit binary and adding its directory to `PATH` resolved it.
- `TMPDIR=/tmp node --test --test-concurrency=2 ecosystem/deployment/*.test.mjs ecosystem/blueprints/installer.test.mjs ecosystem/scripts/*.test.mjs` passed 158 cases with local Kujo 1.10.0, Node 26.12.1, Chromium, the retained Factory demonstration and the canonical path to the pinned Ability MCP bridge. Extracting the same bridge under macOS's `/tmp` symlink caused its CLI to exit silently. Running from `/private/tmp` passed the isolated reporting and portable STDIO cases and the full rerun.
- `TMPDIR=/tmp node --test --test-concurrency=2 ecosystem/scripts/verify-native-packages.mjs` passed 30 cases against pinned plugin and theme archives with local Kujo 1.10.0.

## Hosted release acceptance

[CMS expansion acceptance 48879049704](https://github.com/kujolang/cms/actions/runs/48879049704) completed successfully at `dd76e5eeea43f477e28c18fdd2f105fbf34d4fb9`. Both jobs passed. The component job rebuilt the packages, checked exact artifacts, exercised native CMS composition and browser cases, and certified the assembled ecosystem. The core job passed the native release gate on Kujo 1.10.0.
