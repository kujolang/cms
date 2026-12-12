# CMS plugin hardening for reliable reports and receipts

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. Starting revision `9e786e8697c8697249cac5b50c27a5a3061d9846`. Verified source revision `eba3acc886826916081812f575ab6716ddb021a0`.

Reviewed all 50 release plugins, beginning with the 34 that had no changes in the international input pass. Fixed 16 packages, including 15 from that initial group. The reviewed boundaries include public delivery, authenticated operators, SQLite state, native CMS projections, private provider bridges and portable Ability MCP.

## Baseline

`TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 323 tests from 50 exact candidate ZIPs at the start. The prior hosted acceptance [48989625232](https://github.com/kujolang/cms/actions/runs/48989625232) passed both jobs.

## Plugin findings

A dash marks a boundary reviewed with its existing behavior retained. Changed rows describe confirmed defects and the verified corrections.

### Priority 34

| Mission | Plugin | Priority | Evidence | Result |
| --- | --- | --- | --- | --- |
| P01 | [Content Blocks](../../ecosystem/packages/content-blocks) | — | [src/blocks.mjs](../../ecosystem/packages/content-blocks/src/blocks.mjs) | Rendering keeps typed block constraints, bounded nesting and empty decorative alt text. |
| P02 | [Page Builder](../../ecosystem/packages/page-builder) | — | [src/pages.mjs](../../ecosystem/packages/page-builder/src/pages.mjs) | The editor compares CMS draft revisions before writes and uses the existing block contract. |
| P03 | [Custom Fields](../../ecosystem/packages/custom-fields) | — | [src/fields.mjs](../../ecosystem/packages/custom-fields/src/fields.mjs) | Field choices, reference paths and repeater rows require dense typed input. Existing relationship checks run before writes. |
| P04 | [Content Models](../../ecosystem/packages/content-models) | P0 | [src/models.mjs](../../ecosystem/packages/content-models/src/models.mjs) | Taxonomy lists with missing entries fail before model change planning or serialization. |
| P06 | [Content Templates](../../ecosystem/packages/content-templates) | P0 | [src/cms.mjs](../../ecosystem/packages/content-templates/src/cms.mjs) | A matching creation receipt now reports editorial changes to prepared fields and owned metadata as edited, while retaining the current entry. |
| P08 | [Redirect Manager](../../ecosystem/packages/redirect-manager) | — | [src/store.mjs](../../ecosystem/packages/redirect-manager/src/store.mjs) | Reviewed redirect changes keep the rule graph bounded and preserve deterministic import and repeat receipts. |
| P09 | [Localization](../../ecosystem/packages/localization) | P0 | [src/server.mjs](../../ecosystem/packages/localization/src/server.mjs) | HTML applies the current entry's noindex setting and alternate links even when the source changes between projected list and detail reads. |
| P10 | [Content Importer](../../ecosystem/packages/content-importer) | P0 | [src/import.mjs](../../ecosystem/packages/content-importer/src/import.mjs) | Preview and apply distinguish edited reused drafts from exact reuse. Missing authored entry rows fail validation before CMS reads. |
| P12 | [Schema Builder](../../ecosystem/packages/schema-builder) | P0 | [src/index.mjs](../../ecosystem/packages/schema-builder/src/index.mjs) | Opening-hour weekday arrays reject missing values before producing structured data. |
| P13 | [Analytics](../../ecosystem/packages/analytics) | P0 | [src/server.mjs](../../ecosystem/packages/analytics/src/server.mjs) | Protected reports can filter on retired dimensions still present in the requested dates. New events continue to follow the configured allowlists. |
| P16 | [Popup Builder](../../ecosystem/packages/popup-builder) | — | [src/config.mjs](../../ecosystem/packages/popup-builder/src/config.mjs) | Inclusion, exclusion, time zone and cap rules remain centralized for browser eligibility and preview. |
| P17 | [Social Publisher](../../ecosystem/packages/social-publisher) | — | [src/server.mjs](../../ecosystem/packages/social-publisher/src/server.mjs) | Private queue filters and canonical UTC scheduling maintain bounded, scoped continuation with explicit truncation. |
| P19 | [Campaign Manager](../../ecosystem/packages/campaign-manager) | — | [src/analytics.mjs](../../ecosystem/packages/campaign-manager/src/analytics.mjs) | Daily campaign aggregates validate expected dates, totals and coverage before comparison. |
| P20 | [Reviews & Testimonials](../../ecosystem/packages/reviews-testimonials) | P0 | [src/server.mjs](../../ecosystem/packages/reviews-testimonials/src/server.mjs) | Public JSON reviews and testimonials supply an exact continuation offset and disclose the offset ceiling. |
| P21 | [Commerce](../../ecosystem/packages/commerce) | P0 | [src/server.mjs](../../ecosystem/packages/commerce/src/server.mjs), [src/orders.mjs](../../ecosystem/packages/commerce/src/orders.mjs) | Product and buyer order listing return usable next offsets. Product offsets follow unfiltered CMS rows and owner-scoped history expands only via another page. |
| P22 | [Payments](../../ecosystem/packages/payments) | — | [src/service.mjs](../../ecosystem/packages/payments/src/service.mjs) | Settlement ties together provider identity, local order and exact money, and preserves documented reconciliation states. |
| P24 | [Subscriptions](../../ecosystem/packages/subscriptions) | — | [src/store.mjs](../../ecosystem/packages/subscriptions/src/store.mjs) | Provider event generations and retry queues preserve plan and entitlement identity across replay. |
| P25 | [Digital Downloads](../../ecosystem/packages/digital-downloads) | — | [src/claims.mjs](../../ecosystem/packages/digital-downloads/src/claims.mjs) | Claim tokens and reuse stay scoped to buyer, eligible order and the pinned file version. |
| P26 | [Discounts & Coupons](../../ecosystem/packages/discounts-coupons) | — | [src/discounts.mjs](../../ecosystem/packages/discounts-coupons/src/discounts.mjs) | Committed redemptions bind to the normalized order, currency, and reviewed coupon revision. |
| P27 | [Shipping](../../ecosystem/packages/shipping) | P0 | [src/quotes.mjs](../../ecosystem/packages/shipping/src/quotes.mjs) | A missing region entry fails compilation rather than producing a nonfunctional region mapping. |
| P28 | [Taxes](../../ecosystem/packages/taxes) | — | [src/records.mjs](../../ecosystem/packages/taxes/src/records.mjs) | Settlement history independently validates bounded date filters and discloses pagination ceilings. |
| P29 | [Donations](../../ecosystem/packages/donations) | P0 | [src/model.mjs](../../ecosystem/packages/donations/src/model.mjs) | Missing suggested amounts fail startup configuration before a campaign can render invalid amount controls. |
| P36 | [Learning Management](../../ecosystem/packages/learning-management) | P0 | [src/server.mjs](../../ecosystem/packages/learning-management/src/server.mjs) | Certificate readers reject ambiguous or unsupported format selectors and retain separate printable and JSON representations. |
| P38 | [Comments](../../ecosystem/packages/comments) | P0 | [src/comments.mjs](../../ecosystem/packages/comments/src/comments.mjs), [src/server.mjs](../../ecosystem/packages/comments/src/server.mjs) | The public thread discloses when approved comments exceed its display cap. Reply eligibility continues to inspect the complete approved parent chain. |
| P40 | [Client Portal](../../ecosystem/packages/client-portal) | — | [src/store.mjs](../../ecosystem/packages/client-portal/src/store.mjs) | Private project history maintains independent stable checkpoints and explicit project scope. |
| P41 | [Backup & Restore](../../ecosystem/packages/backup-restore) | — | [src/cli.mjs](../../ecosystem/packages/backup-restore/src/cli.mjs) | Snapshot verification checks native SQLite integrity and both checksum and byte count before recovery. |
| P42 | [Security Center](../../ecosystem/packages/security-center) | — | [src/activity.mjs](../../ecosystem/packages/security-center/src/activity.mjs) | Protected Activity Log evidence remains an allowlisted bounded projection with an explicit unavailable state. |
| P43 | [Performance](../../ecosystem/packages/performance) | — | [src/measure.mjs](../../ecosystem/packages/performance/src/measure.mjs) | Capped response measurements preserve evidence and release the reader if stream cancellation fails. |
| P44 | [Accessibility](../../ecosystem/packages/accessibility) | P0 | [src/index.mjs](../../ecosystem/packages/accessibility/src/index.mjs) | The contrast API rejects incomplete RGB triples instead of returning a non-numeric ratio. |
| P45 | [Privacy Manager](../../ecosystem/packages/privacy-manager) | P0 | [src/privacy.mjs](../../ecosystem/packages/privacy-manager/src/privacy.mjs) | Missing policy purposes produce a validation error before opening a write transaction. |
| P46 | [Activity Log](../../ecosystem/packages/activity-log) | — | [src/audit.mjs](../../ecosystem/packages/activity-log/src/audit.mjs) | Stable checkpoints and compact pseudonymous actor summaries keep raw values out of projections. |
| P47 | [Automation](../../ecosystem/packages/automation) | — | [src/service.mjs](../../ecosystem/packages/automation/src/service.mjs) | Queued actions check native identity, approval version and retry eligibility before effects. |
| P48 | [AI Editorial Assistant](../../ecosystem/packages/ai-editorial-assistant) | P0 | [src/proposals.mjs](../../ecosystem/packages/ai-editorial-assistant/src/proposals.mjs) | Sparse source IDs and expected digests fail validation before source retrieval or provider admission. |
| P49 | [Publishing House](../../ecosystem/packages/publishing-house) | — | [src/handoffs.mjs](../../ecosystem/packages/publishing-house/src/handoffs.mjs) | Reviewed Factory handoffs keep transaction evidence and reject inconsistent cursors during legacy discovery. |

### Remaining 16

| Mission | Plugin | Priority | Evidence | Result |
| --- | --- | --- | --- | --- |
| P05 | [Editorial Workflow](../../ecosystem/packages/editorial-workflow) | — | [src/workflow.mjs](../../ecosystem/packages/editorial-workflow/src/workflow.mjs) | Queued publishing binds the approved revision and explicit zoned schedule, with recovery through the retained native receipt. |
| P07 | [Media Manager](../../ecosystem/packages/media-manager) | — | [src/server.mjs](../../ecosystem/packages/media-manager/src/server.mjs) | Native continuation is available on empty filtered pages and usage includes distinct entry, model and reference coverage. |
| P11 | [SEO Toolkit](../../ecosystem/packages/seo-toolkit) | — | [src/index.mjs](../../ecosystem/packages/seo-toolkit/src/index.mjs) | Bounded discovery suppresses orphan conclusions on incomplete scans and compares canonically equivalent metadata. |
| P14 | [Newsletter](../../ecosystem/packages/newsletter) | — | [src/store.mjs](../../ecosystem/packages/newsletter/src/store.mjs) | Durable state binds scheduled sends to a zoned timestamp and existing opt-in generation. |
| P15 | [Forms Builder](../../ecosystem/packages/forms-builder) | — | [src/form.mjs](../../ecosystem/packages/forms-builder/src/form.mjs) | Authored form shape and conditional entries are checked before submission and snapshots retain the correct revision. |
| P18 | [Search](../../ecosystem/packages/search) | P0 | [src/index.mjs](../../ecosystem/packages/search/src/index.mjs) | Queries with stale excluded candidates or a degraded index disclose incomplete coverage. A synthetic check requiring completeness fails until a fresh confirmed index is available. |
| P23 | [Memberships](../../ecosystem/packages/memberships) | — | [src/memberships.mjs](../../ecosystem/packages/memberships/src/memberships.mjs) | Entitlements consider active qualifying grant rows independently of the history display ceiling. |
| P30 | [Affiliate Manager](../../ecosystem/packages/affiliate-manager) | — | [src/attribution.mjs](../../ecosystem/packages/affiliate-manager/src/attribution.mjs) | Affiliate reports aggregate separately by currency and reconcile against verified order evidence. |
| P31 | [Bookings](../../ecosystem/packages/bookings) | — | [src/store.mjs](../../ecosystem/packages/bookings/src/store.mjs) | Reservations validate the offered canonical slot, staff eligibility, and transaction conflicts independently of operator time filters. |
| P32 | [Events](../../ecosystem/packages/events) | — | [src/server.mjs](../../ecosystem/packages/events/src/server.mjs) | Public event schedule windows verify time zone, native inventory shape and deterministic ordering before public projection. |
| P33 | [Directories](../../ecosystem/packages/directories) | — | [src/index.mjs](../../ecosystem/packages/directories/src/index.mjs) | Directory queries keep typed facets, distinct pagination and canonical matching with script-appropriate marks. |
| P34 | [CRM](../../ecosystem/packages/crm) | — | [src/crm.mjs](../../ecosystem/packages/crm/src/crm.mjs) | The name filter and its count use ownership-scoped SQL and a consistent Unicode key. |
| P35 | [Lead Manager](../../ecosystem/packages/lead-manager) | — | [src/leads.mjs](../../ecosystem/packages/lead-manager/src/leads.mjs) | Follow-up updates validate the explicit time and operate on the reviewed lead version. |
| P37 | [Community](../../ecosystem/packages/community) | — | [src/community.mjs](../../ecosystem/packages/community/src/community.mjs) | Title filtering preserves group eligibility and declares when the report ceiling prevents complete output. |
| P39 | [Job Board](../../ecosystem/packages/job-board) | — | [src/server.mjs](../../ecosystem/packages/job-board/src/server.mjs) | Published inventory checks source completeness and title search uses canonical equivalents without altering authored content. |
| P50 | [Agent Control Center](../../ecosystem/packages/agent-control-center) | — | [src/server.mjs](../../ecosystem/packages/agent-control-center/src/server.mjs) | Assignment and artifact queries stay bounded and scoped to configured operators and capabilities. |

## Implemented behavior and compatibility

- The existing Commerce and public Reviews endpoints expose continuation. Commerce validates the native catalog page before returning it, and buyer history checks at most one extra receipt without expiring that lookahead row. Reviews continues the selected collection and view. Comments reads one extra approved row to distinguish complete threads from those that reach the 200-item display ceiling. Its HTML fragment displays that ceiling when relevant.
- Analytics reporting accepts a removed collection dimension only when the requested date range contains it in retained local data. Collection keeps its configured allowlists. Search's existing `truncated` field now also reflects observed index degradation and stale candidates. A caller that requires complete coverage receives a failed expectation in those cases.
- Import and template replays keep their prior idempotency behavior. The additive `edited` flag identifies a retained editorial revision without changing it. The importer compares title, excerpt and body. The template command also compares current status and template-owned metadata. Localized HTML recomputes SEO rules from the current published entry while retaining the other verified translations from the group.
- Sparse optional and required arrays are rejected before rendering or persistence. This covers portable taxonomies and import rows, business-hour weekdays, shipping regions, contribution presets, Privacy Manager purposes, RGB channels, and AI source IDs and digests. Certificate output accepts the documented JSON default and printable HTML and rejects ambiguous format selectors.
- Package schemas, dependencies and connector environment variables keep their existing contracts. Public and private callers retain the same auth boundaries. Additive coverage and receipt fields are available through the existing HTTP and CLI entry points. No Ability descriptors gained capabilities or expose larger payloads.

## Resource and release review

Compared source and exact archive contracts, workflow coverage, explicit API limits, default response sizes, retry behavior, command output, file/response lifetimes, state transitions, provider boundaries and agent-visible result schemas. Updates add one lookahead row where needed and preserve page sizes. Analytics performs bounded retained-day checks only for filters that are absent from the active collection configuration. The 50 ZIPs totaled 1,039,430 bytes before and 1,042,642 after, an increase of 3,212 bytes. No latency, memory, or token improvement is claimed. Dependency changes and code removal had no implementation justification in this pass.

There are no confirmed unresolved release blockers or changes required in sibling repositories. Comments retains its documented bounded public projection and moderation operations still work independently of that projection.

## Exact ZIP and catalog verification

- `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 327 cases across the 50 extracted candidate ZIPs.
- `node ecosystem/scripts/certify.mjs --artifact-check --summary` certified 99 missions and verified 90 candidate artifacts with zero invalid entries.
- Repackaged 16 changed plugins using `npm --prefix ecosystem/packages/<slug> run package` and updated their detached release evidence. `git diff --check 9e786e8..HEAD` passed.

## Native, composition and agent verification

- `TMPDIR=/tmp node --test --test-concurrency=2 ecosystem/deployment/*.test.mjs ecosystem/blueprints/installer.test.mjs ecosystem/scripts/*.test.mjs` passed 162 cases with Kujo 1.10.0, Node 26.12.1, Chromium, pinned Factory evidence and the canonical macOS path to the pinned Ability MCP bridge. This source-level run included the exact plugin inventory, native Ability discovery and a private STDIO MCP report.
- The first native run found one existing fixture that expected a stale Search response to report complete coverage. Commit `eba3acc` updates the packaged fixture and tests the required-completeness CLI exit code against the native CMS. The final `TMPDIR=/tmp node --test --test-concurrency=2 ecosystem/scripts/verify-native-packages.mjs` uses the updated ZIP.

The final native run passed all 30 exact archive cases.

## Hosted release acceptance

[CMS expansion acceptance 49000818647](https://github.com/kujolang/cms/actions/runs/49000818647) passed both the component-and-CMS job and the native core release gate at the verified source revision. The four source and regression commits are `eb52ac7`, `c44b8fa`, `48634b6` and `eba3acc`.
