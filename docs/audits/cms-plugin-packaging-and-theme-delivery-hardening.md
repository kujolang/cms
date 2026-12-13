# CMS plugin packaging and theme delivery hardening

## Scope and baseline

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. Starting SHA `28f21303803faf64a733d612d936036fc429bae8`. Ending source SHA `91f22c184a8c37ec763873477ae5aaf8a95448e3`.

The 50 expansion plugins and 30 expansion themes each have their own source tree, package command, archive and receipt in the CMS Git repository. This pass follows each plugin's build to the exact installed archive and each theme's public delivery to its exact isolated runtime. It includes a per-package ledger with links to implementation and a representative runtime check. The preceding pass covered blueprint recovery. [Previous audit](cms-blueprint-preflight-and-recovery-hardening.md)

Locally, the starting snapshot passed 336 tests across the 50 exact plugin ZIPs and 52 tests across the 30 theme package suites. Strict certification passed all 99 missions and all 90 candidate artifacts. Both preceding hosted jobs passed. [Previous acceptance](https://github.com/kujolang/cms/actions/runs/49031698890)

## Findings and fixes

| ID | Priority | Area | Finding | Evidence and fix | Status |
| --- | --- | --- | --- | --- | --- |
| 01 | P0 | 50 plugin packagers | Builds could replace a usable release with ZIPs above the CMS expanded or compressed size limit. The CMS then refused the new package. | All builders count actual staged or read bytes, reject expanded content above 64 MiB and reject compressed output above 16 MiB before replacing ZIP or receipt. All 50 exact packages retained their previous output when their next build exceeded the expanded limit. Content Blocks and Newsletter also proved the compressed limit in the two builder families. | Fixed |
| 02 | P0 | 25 Node plugin packagers | Direct writes could truncate an existing archive or receipt when an output write failed. | Stage in the destination filesystem and use file renames for the archive and receipt. Compute both from the staged archive. | Fixed |
| 03 | P0 | 30 themes | An upstream result could carry the wrong published entry identity. The article path could also read terms using an invalid ID and accept an unrelated expanded record. | Require content type and slug on the first result and match the expanded result's positive ID, type and slug. Both delivery adapters kept valid content available and returned no record for mismatches and drafts. | Fixed |
| 04 | P1 | 30 themes | The shared runtime retained discovery error bodies until timeout. Journal read JSON error bodies and gave the WebMCP script media type to unsuccessful upstream responses. | Release response bodies immediately where the caller discards them. Journal now rejects unsuccessful script responses with the upstream status and an empty text response. | Fixed |
| 05 | P0 | 30 theme packagers | Theme release checks expressed as Python assertions vanished under optimization. Journal also shared one scratch ZIP path between builds. | Make package limits and source checks explicit. Use a distinct staging directory per Journal build. The shared builder rejects a manifest version mismatch under `python3 -O`. | Fixed |
| 06 | P1 | Release qualification | Theme changes require a fresh isolated deployment receipt. The active verifier and mission graph previously pointed at an older date-specific record. | Retain historical evidence and use a stable current receipt path. Populate it from the successful rootless and Linux jobs and verify it against every current theme digest. | Fixed |

[Plugin release regression](../../ecosystem/scripts/verify-plugin-build-limits.test.mjs) · [Theme delivery regression](../../ecosystem/scripts/verify-theme-detail-binding.test.mjs) · [Current theme qualification receipt](../../ecosystem/evidence/theme-deployment-current.json)

## Measurements and compatibility

| Artifact group | Before | After |
| --- | ---: | ---: |
| 50 plugin ZIPs | 1,046,496 bytes | 1,055,181 bytes |
| 30 theme ZIPs | 6,131,522 bytes | 6,138,087 bytes |

Builder changes retain the versioned archive layouts and detached receipt schema. Each rename replaces one complete file. Consumers still verify the pair by digest, since the two files are published separately. Plugin runtime, API, CLI and MCP interfaces were exercised through their existing contracts. The valid public theme paths retain their schema and configuration. Only inconsistent upstream detail responses and discarded error responses take the tightened paths. No dependency changes were made. Runtime latency, memory and model-token usage were unmeasured.

## Checklist coverage

| Phase | Review evidence |
| --- | --- |
| 0–2. Scope, baseline, complexity | Verified the Git boundary, walked each release descriptor and its independent build, read the shared and standalone theme clients, and checked the existing runtime and artifact baselines. Kept independent plugin scripts because distributed ZIPs rebuild without the monorepo. |
| 3–4. Performance and resources | Removed the redundant archive copy from the Node packagers and limited expanded input, compressed output and rejected upstream body lifetimes. |
| 5–6. Agent context and output | Preserved compact release receipts and evidence summaries. Existing agent catalog and tool schemas remain compatible. Package production requires no model interaction. |
| 7–9. Failures, security and state | Exercised failed build preservation, invalid manifest handling, mismatched public identity and draft exclusion. Scoped reviews used ordinary fixture data. |
| 10–13. Contracts, dependencies, tests and CI | Matched candidate bytes to all detached pins, verified exact package tests, and refreshed deployment proof through both isolated runner types. Added 54 regression cases to existing acceptance. |
| 14–16. Documentation, agent workflow and cleanup | Updated archive limit and verification guidance. Kept the original deployment evidence and all supported package entry points. |

## Verification

- `node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 336 tests across all 50 exact plugin ZIPs both before and after the changes.
- `node --test ecosystem/scripts/verify-plugin-build-limits.test.mjs` passed 52 cases, covering all 50 packagers separately and both formats' compressed limit.
- `node --test ecosystem/scripts/{verify-theme-structured-data,verify-theme-detail-binding}.test.mjs` passed 33 cases, covering all 30 exact theme ZIPs and the new delivery and optimization regressions.
- Catalog, certification and theme boundary tests passed 12 cases. Strict certification verified 99 missions and 90 candidate artifacts. `git diff --check` passed.
- The first hosted theme run exposed a Journal author-profile test fixture missing the native type and slug fields. Correcting the fixture preserved the author rendering assertion. The replacement deployment run passed the rootless Workcell, the smoke test and all six Linux shards. [Theme deployment qualification](https://github.com/kujolang/cms/actions/runs/49121079099)
- Second builds matched the detached receipt for each of the 80 packages using `node ecosystem/scripts/package-release.mjs verify ZIP RELEASE_JSON`. The 30 standalone theme suites passed 52 tests again.
- The two baseline builders accepted expanded archives of 67,132,971 bytes for Content Blocks and 67,187,428 bytes for Newsletter in disposable copies. The corresponding corrected builders reject those inputs before replacing a release.

- Final hosted acceptance passed both jobs at the ending source SHA. It reran 336 exact plugin ZIP tests, 222 compatibility and composition cases, and 30 native lifecycle cases. All 99 missions were certified and all 90 artifacts verified. [Hosted acceptance](https://github.com/kujolang/cms/actions/runs/49121329401)

## Package-by-package ledger

### Plugins

Each expanded-budget failure check ran with that exact plugin ZIP in a separate scratch directory.

| Package | Focused runtime source and representative check | Package tests |
| --- | --- | ---: |
| [P01 Content Blocks](../../ecosystem/evidence/content-blocks.json) | sample pattern renders semantic, responsive markup. [Source](../../ecosystem/packages/content-blocks/src/blocks.mjs) | 10 |
| [P02 Page Builder](../../ecosystem/evidence/page-builder.json) | draft saves create CMS revisions, preserve meta and reject stale or unsafe blocks. [Source](../../ecosystem/packages/page-builder/src/pages.mjs) | 7 |
| [P03 Custom Fields](../../ecosystem/evidence/custom-fields.json) | validates all field types and emits bounded typed reference paths. [Source](../../ecosystem/packages/custom-fields/src/fields.mjs) | 12 |
| [P04 Content Models](../../ecosystem/evidence/content-models.json) | rejects undocumented or invalid fields in a portable model. [Source](../../ecosystem/packages/content-models/src/models.mjs) | 8 |
| [P05 Editorial Workflow](../../ecosystem/evidence/editorial-workflow.json) | separate people request, approve and schedule a draft; calendar and inbox scope follow assignments. [Source](../../ecosystem/packages/editorial-workflow/src/workflow.mjs) | 12 |
| [P06 Content Templates](../../ecosystem/evidence/content-templates.json) | renders portable heading/text blocks, prose, and typed field defaults into a draft. [Source](../../ecosystem/packages/content-templates/src/templates.mjs) | 14 |
| [P07 Media Manager](../../ecosystem/evidence/media-manager.json) | checks actual CMS bytes and rejects malformed, external and oversized files. [Source](../../ecosystem/packages/media-manager/src/media.mjs) | 4 |
| [P08 Redirect Manager](../../ecosystem/evidence/redirect-manager.json) | canonical paths support escaped Unicode and reject unsafe or reserved targets. [Source](../../ecosystem/packages/redirect-manager/src/store.mjs) | 8 |
| [P09 Localization](../../ecosystem/evidence/localization.json) | validates locales, menu hints and fallback cycles. [Source](../../ecosystem/packages/localization/src/server.mjs) | 9 |
| [P10 Content Importer](../../ecosystem/evidence/content-importer.json) | normalizes quoted CSV and markdown, maps columns and rejects XML entity declarations. [Source](../../ecosystem/packages/content-importer/src/import.mjs) | 6 |
| [P11 SEO Toolkit](../../ecosystem/evidence/seo-toolkit.json) | audits published indexable pages and ranks useful same-site links. [Source](../../ecosystem/packages/seo-toolkit/src/discovery.mjs) | 11 |
| [P12 Schema Builder](../../ecosystem/evidence/schema-builder.json) | compiles all six portable models with named nested types and resolved URLs. [Source](../../ecosystem/packages/schema-builder/src/index.mjs) | 12 |
| [P13 Analytics](../../ecosystem/evidence/analytics.json) | the hourly sweep removes expired counts while the connector is idle. [Source](../../ecosystem/packages/analytics/src/server.mjs) | 9 |
| [P14 Newsletter](../../ecosystem/evidence/newsletter.json) | double opt-in, segmentation, scheduling, reports, and unsubscribe. [Source](../../ecosystem/packages/newsletter/src/store.mjs) | 12 |
| [P15 Forms Builder](../../ecosystem/evidence/forms-builder.json) | published forms enforce typed and conditional fields on the server. [Source](../../ecosystem/packages/forms-builder/src/server.mjs) | 9 |
| [P16 Popup Builder](../../ecosystem/evidence/popup-builder.json) | offline operator preview shares route and schedule rules and reports consent for rolling caps. [Source](../../ecosystem/packages/popup-builder/src/client.mjs) | 5 |
| [P17 Social Publisher](../../ecosystem/evidence/social-publisher.json) | Bluesky preserves approved public text and checks the fixed account and CMS activation. [Source](../../ecosystem/packages/social-publisher/src/service.mjs) | 9 |
| [P18 Search](../../ecosystem/evidence/search.json) | indexes only public eligible records; ranks text and applies filters. [Source](../../ecosystem/packages/search/src/index.mjs) | 12 |
| [P19 Campaign Manager](../../ecosystem/evidence/campaign-manager.json) | creates first-party attributed links without inheriting private URL components. [Source](../../ecosystem/packages/campaign-manager/src/index.mjs) | 7 |
| [P20 Reviews & Testimonials](../../ecosystem/evidence/reviews-testimonials.json) | operator moderation exposes only approved, escaped reviews and author-consented testimonials. [Source](../../ecosystem/packages/reviews-testimonials/src/server.mjs) | 5 |
| [P21 Commerce](../../ecosystem/evidence/commerce.json) | checkout reports invalid encoding as an input error and accepts a corrected request. [Source](../../ecosystem/packages/commerce/src/orders.mjs) | 11 |
| [P22 Payments](../../ecosystem/evidence/payments.json) | hosted checkout uses the held total and only a verified authoritative payment advances Commerce. [Source](../../ecosystem/packages/payments/src/service.mjs) | 9 |
| [P23 Memberships](../../ecosystem/evidence/memberships.json) | private resources require current qualifying grants and deny even unentitled managers. [Source](../../ecosystem/packages/memberships/src/memberships.mjs) | 5 |
| [P24 Subscriptions](../../ecosystem/evidence/subscriptions.json) | enrollment generations preserve legacy references and wait for durable revocation. [Source](../../ecosystem/packages/subscriptions/src/store.mjs) | 7 |
| [P25 Digital Downloads](../../ecosystem/evidence/digital-downloads.json) | downloads require an authenticated paid owner and a configured, verified private file. [Source](../../ecosystem/packages/digital-downloads/src/server.mjs) | 3 |
| [P26 Discounts & Coupons](../../ecosystem/evidence/discounts-coupons.json) | percentage uses exact eligible minor units, subtotal minimum and explicit currency. [Source](../../ecosystem/packages/discounts-coupons/src/discounts.mjs) | 4 |
| [P27 Shipping](../../ecosystem/evidence/shipping.json) | specific zones, weight rounding, free thresholds and currency are deterministic. [Source](../../ecosystem/packages/shipping/src/fulfillment.mjs) | 4 |
| [P28 Taxes](../../ecosystem/evidence/taxes.json) | configured regions and categories round minor units per line deterministically. [Source](../../ecosystem/packages/taxes/src/records.mjs) | 7 |
| [P29 Donations](../../ecosystem/evidence/donations.json) | only exact approved campaign money and safe configuration are accepted. [Source](../../ecosystem/packages/donations/src/store.mjs) | 6 |
| [P30 Affiliate Manager](../../ecosystem/evidence/affiliate-manager.json) | referral signatures, fixed-point commission and single-order receipts. [Source](../../ecosystem/packages/affiliate-manager/src/attribution.mjs) | 3 |
| [P31 Bookings](../../ecosystem/evidence/bookings.json) | DST skips non-existent and crossing wall times and distinguishes repeated hours. [Source](../../ecosystem/packages/bookings/src/schedule.mjs) | 8 |
| [P32 Events](../../ecosystem/evidence/events.json) | projects only published event data and validates schedules and ticket links. [Source](../../ecosystem/packages/events/src/events.mjs) | 5 |
| [P33 Directories](../../ecosystem/evidence/directories.json) | validates supported listing types, custom values and draft-only submission. [Source](../../ecosystem/packages/directories/src/index.mjs) | 6 |
| [P34 CRM](../../ecosystem/evidence/crm.json) | deduplicates contact intake without overwriting owned contact details. [Source](../../ecosystem/packages/crm/src/crm.mjs) | 4 |
| [P35 Lead Manager](../../ecosystem/evidence/lead-manager.json) | preserves a pending receipt and links to CRM once a retry succeeds. [Source](../../ecosystem/packages/lead-manager/src/leads.mjs) | 5 |
| [P36 Learning Management](../../ecosystem/evidence/learning-management.json) | public projection excludes lesson bodies and draft courses. [Source](../../ecosystem/packages/learning-management/src/learning.mjs) | 4 |
| [P37 Community](../../ecosystem/evidence/community.json) | group access requires an active qualifying membership and hides private identities. [Source](../../ecosystem/packages/community/src/community.mjs) | 5 |
| [P38 Comments](../../ecosystem/evidence/comments.json) | approval exposes only a full approved ancestry and escapes the comment and author. [Source](../../ecosystem/packages/comments/src/comments.mjs) | 4 |
| [P39 Job Board](../../ecosystem/evidence/job-board.json) | requires published and unexpired typed entries and emits only public metadata. [Source](../../ecosystem/packages/job-board/src/jobs.mjs) | 3 |
| [P40 Client Portal](../../ecosystem/evidence/client-portal.json) | Account membership and an explicit project grant are both required. [Source](../../ecosystem/packages/client-portal/src/files.mjs) | 4 |
| [P41 Backup & Restore](../../ecosystem/evidence/backup-restore.json) | uses native CMS snapshots, checks evidence and restores only an explicit new destination. [Source](../../ecosystem/packages/backup-restore/src/cli.mjs) | 1 |
| [P42 Security Center](../../ecosystem/evidence/security-center.json) | finds defensive configuration, policy and dependency issues without returning raw data. [Source](../../ecosystem/packages/security-center/src/review.mjs) | 5 |
| [P43 Performance](../../ecosystem/evidence/performance.json) | only configured paths are measured, broken budgets yield local advisory evidence. [Source](../../ecosystem/packages/performance/src/measure.mjs) | 6 |
| [P44 Accessibility](../../ecosystem/evidence/accessibility.json) | measures WCAG contrast for opaque numeric colors. [Source](../../ecosystem/packages/accessibility/src/index.mjs) | 6 |
| [P45 Privacy Manager](../../ecosystem/evidence/privacy-manager.json) | policy revisions and consent compare-and-set require renewed, separately recorded grants. [Source](../../ecosystem/packages/privacy-manager/src/privacy.mjs) | 6 |
| [P46 Activity Log](../../ecosystem/evidence/activity-log.json) | activity pages with cursor and exact filters, omitting raw audit data. [Source](../../ecosystem/packages/activity-log/src/audit.mjs) | 1 |
| [P47 Automation](../../ecosystem/evidence/automation.json) | signed webhook handling rejects source and contract mismatches, deduplicates and bounds rules. [Source](../../ecosystem/packages/automation/src/service.mjs) | 7 |
| [P48 AI Editorial Assistant](../../ecosystem/evidence/ai-editorial-assistant.json) | requires explicit admission, retains citations and rejects unsupported quotes. [Source](../../ecosystem/packages/ai-editorial-assistant/src/proposals.mjs) | 8 |
| [P49 Publishing House](../../ecosystem/evidence/publishing-house.json) | only pinned Factory Python verifies package bytes, even if the working source is edited. [Source](../../ecosystem/packages/publishing-house/src/factory.mjs) | 3 |
| [P50 Agent Control Center](../../ecosystem/evidence/agent-control-center.json) | registrations allow original capabilities only and reject arbitrary approval and artifact paths. [Source](../../ecosystem/packages/agent-control-center/src/evidence.mjs) | 5 |

### Themes

Each standalone theme suite ran separately and each rebuilt ZIP has a matching isolated deployment receipt.

| Package | Focused runtime source and representative check | Package tests |
| --- | --- | ---: |
| [T01 Dispatch](../../ecosystem/evidence/dispatch-theme.json) | Dispatch renders breaking news, feature story, searchable archive and editorial sections. [Source](../../ecosystem/packages/dispatch-theme/app/theme.mjs) | 2 |
| [T02 Editorial](../../ecosystem/evidence/editorial-theme.json) | Editorial presents cover stories, issues, contributor profiles and category archives. [Source](../../ecosystem/packages/editorial-theme/app/theme.mjs) | 4 |
| [T03 Journal](../../ecosystem/evidence/journal-theme.json) | home reads published content, safe CMS menus and active Journal settings. [Source](../../ecosystem/packages/journal-theme/server.mjs) | 6 |
| [T04 Byline](../../ecosystem/evidence/byline-theme.json) | Byline serves its public publishing routes and protects CMS authority. [Source](../../ecosystem/packages/byline-theme/app/theme.mjs) | 1 |
| [T05 Signal](../../ecosystem/evidence/signal-theme.json) | Signal serves its public publishing routes and protects CMS authority. [Source](../../ecosystem/packages/signal-theme/app/theme.mjs) | 1 |
| [T06 Frequency](../../ecosystem/evidence/frequency-theme.json) | Frequency serves its public publishing routes and protects CMS authority. [Source](../../ecosystem/packages/frequency-theme/app/theme.mjs) | 1 |
| [T07 Archive](../../ecosystem/evidence/archive-theme.json) | Archive presents published collections, ordered images and project notes. [Source](../../ecosystem/packages/archive-theme/app/theme.mjs) | 1 |
| [T08 Index](../../ecosystem/evidence/index-theme.json) | Index exposes versioned guides, search, nesting, headings and code samples. [Source](../../ecosystem/packages/index-theme/app/theme.mjs) | 1 |
| [T09 Foundation](../../ecosystem/evidence/foundation-theme.json) | Foundation renders business services, team, locations, testimonials and FAQs. [Source](../../ecosystem/packages/foundation-theme/app/theme.mjs) | 1 |
| [T10 Tradesman](../../ecosystem/evidence/tradesman-theme.json) | Tradesman serves services, service areas, projects, reviews, quotes and booking links. [Source](../../ecosystem/packages/tradesman-theme/app/theme.mjs) | 2 |
| [T11 Counsel](../../ecosystem/evidence/counsel-theme.json) | Counsel renders domain content and limits operations to the public surface. [Source](../../ecosystem/packages/counsel-theme/app/directory.mjs) | 1 |
| [T12 Practice](../../ecosystem/evidence/practice-theme.json) | Practice renders domain content and limits operations to the public surface. [Source](../../ecosystem/packages/practice-theme/app/directory.mjs) | 1 |
| [T13 Ledger](../../ecosystem/evidence/ledger-theme.json) | Ledger renders domain content and limits operations to the public surface. [Source](../../ecosystem/packages/ledger-theme/app/directory.mjs) | 1 |
| [T14 Agency](../../ecosystem/evidence/agency-theme.json) | Agency serves case evidence, services, team and safe inquiries. [Source](../../ecosystem/packages/agency-theme/app/theme.mjs) | 1 |
| [T15 Blueprint](../../ecosystem/evidence/blueprint-theme.json) | Blueprint renders its CMS public routes and preserves the admin boundary. [Source](../../ecosystem/packages/blueprint-theme/app/theme.mjs) | 1 |
| [T16 Estate](../../ecosystem/evidence/estate-theme.json) | Estate renders real property, gallery, agent and inquiry content. [Source](../../ecosystem/packages/estate-theme/app/theme.mjs) | 2 |
| [T17 Supply](../../ecosystem/evidence/supply-theme.json) | Supply renders published CMS routes and preserves private boundaries. [Source](../../ecosystem/packages/supply-theme/app/store.mjs) | 2 |
| [T18 Thread](../../ecosystem/evidence/thread-theme.json) | Thread publishes collections, product variants, bag and size guide. [Source](../../ecosystem/packages/thread-theme/public/cart.js) | 3 |
| [T19 Merchant](../../ecosystem/evidence/merchant-theme.json) | Merchant renders published CMS routes and preserves private boundaries. [Source](../../ecosystem/packages/merchant-theme/app/store.mjs) | 2 |
| [T20 Digital Goods](../../ecosystem/evidence/digital-goods-theme.json) | Digital Goods renders published CMS routes and preserves private boundaries. [Source](../../ecosystem/packages/digital-goods-theme/app/store.mjs) | 2 |
| [T21 Table](../../ecosystem/evidence/table-theme.json) | Table renders its CMS public routes and preserves the admin boundary. [Source](../../ecosystem/packages/table-theme/app/directory.mjs) | 1 |
| [T22 Market](../../ecosystem/evidence/market-theme.json) | Market renders published CMS routes and preserves private boundaries. [Source](../../ecosystem/packages/market-theme/app/store.mjs) | 1 |
| [T23 Backstage](../../ecosystem/evidence/backstage-theme.json) | Backstage presents artists, music playback, tour details, merch and press. [Source](../../ecosystem/packages/backstage-theme/app/theme.mjs) | 3 |
| [T24 Venue](../../ecosystem/evidence/venue-theme.json) | Venue renders its CMS public routes and preserves the admin boundary. [Source](../../ecosystem/packages/venue-theme/app/directory.mjs) | 1 |
| [T25 Collective](../../ecosystem/evidence/collective-theme.json) | Collective renders tiers, events and public community content. [Source](../../ecosystem/packages/collective-theme/app/theme.mjs) | 2 |
| [T26 Academy](../../ecosystem/evidence/academy-theme.json) | Academy provides courses, instructor profiles and lesson navigation. [Source](../../ecosystem/packages/academy-theme/app/theme.mjs) | 2 |
| [T27 Cause](../../ecosystem/evidence/cause-theme.json) | Cause renders public programs, volunteer links, fundraising progress, impact and events. [Source](../../ecosystem/packages/cause-theme/app/theme.mjs) | 2 |
| [T28 Athletic](../../ecosystem/evidence/athletic-theme.json) | Athletic renders its CMS public routes and preserves the admin boundary. [Source](../../ecosystem/packages/athletic-theme/app/directory.mjs) | 1 |
| [T29 Launchpad](../../ecosystem/evidence/launchpad-theme.json) | Launchpad renders the complete product site and configurable CTA. [Source](../../ecosystem/packages/launchpad-theme/app/theme.mjs) | 2 |
| [T30 Studio](../../ecosystem/evidence/studio-theme.json) | Studio displays project galleries, work history, services, testimonial and contact routes. [Source](../../ecosystem/packages/studio-theme/app/theme.mjs) | 1 |
