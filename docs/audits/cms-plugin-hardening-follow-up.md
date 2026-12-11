# CMS plugin hardening follow-up

## Repository and baseline

This review covers all 50 plugins in the CMS ecosystem, starting on `codex/cms-extension-ecosystem` at `1a332eb`. The [preceding depth pass](cms-plugin-deep-review.md) implemented 262 behaviors and passed 279 tests from exact package archives. The [preceding hosted acceptance](https://github.com/kujolang/cms/actions/runs/48622619352) passed both jobs.

The follow-up used the Kujo Hardening checklist in fix mode. It reviewed the live plugin code and existing regression evidence, including API and CLI inputs, access and data projections, persistence and replay, timings and state transitions, runtime limits, and package compatibility. Provider-dependent behavior uses the existing fixture contracts. The test commands remain the package's `npm test`, the rebuilt package's `npm run package`, the CMS release certification script, and the hosted expansion acceptance workflow. Review and fixes were kept within the CMS plugin packages.

## P01–P13

Reviewed durable CMS baseline `1a332eb` in fix mode. All 13 package suites passed at baseline. Scope was public and protected plugin contracts, authoring integrity, bounded files and requests, and behavior introduced in the preceding product pass. Package versions stay at 1.0.0. Web provider calls, native CMS implementation changes and production performance measurements were outside package scope.

| Package | Finding and result | Evidence |
| --- | --- | --- |
| P01 Content Blocks | Reviewed dimensions, captions, headings, URL handling and bounded list rendering. No high-confidence change identified. | `content-blocks/test/blocks.test.mjs`, baseline 9 passed. |
| P02 Page Builder | Reviewed token binding, native guarded composition, semantic no-op and malformed metadata repair. No high-confidence change identified. | `page-builder/test/pages.test.mjs`, baseline 7 passed. |
| P03 Custom Fields | Fixed scheduled content accepting draft relationships through authenticated lookup. Scheduled and published destinations use anonymous relationship resolution and require an eligible published target. | `custom-fields/test/fields.test.mjs`, exact ZIP 11 passed; native ZIP fixture passed on 1.2.2. |
| P04 Content Models | Reviewed preview, sample validation, status counts and pagination. No scoped write change. Native model updates still lack compare-and-swap between final preview and write. | `content-models/test/models.test.mjs`, baseline 8 passed. |
| P05 Editorial Workflow | Fixed queued observation/recovery and sync accepting an externally changed schedule. New schedules also transactionally bind approved content through scheduled/publication transitions. Legacy schedules report `content_verified:false` and preserve timestamp checks. | `editorial-workflow/test/workflow.test.mjs`, exact ZIP 11 passed; native 1.2.2 scheduler probe passed from the exact ZIP via `editorial-workflow/scripts/verify-cms.mjs`. |
| P06 Content Templates | CLI now rejects non-regular input before bounded reads and opens with nonblocking semantics. | `content-templates/test/templates.test.mjs`, exact ZIP 11 passed; native ZIP fixture passed on 1.2.2. |
| P07 Media Manager | Reviewed expected collection versions, deletion tombstones, collection scope and pagination. No scoped change. External CMS media writers still lack shared compare-and-swap. | `media-manager/test/media.test.mjs`, baseline 4 passed. |
| P08 Redirect Manager | Reviewed reviewed-import transaction, trace cap, private expected-rule removal and status filters. No high-confidence change identified. | `redirect-manager/test/redirect-manager.test.mjs`, baseline 7 passed. |
| P09 Localization | Reviewed exact-vs-fallback routing, x-default selection, non-indexable links, and deterministic sitemap. No high-confidence change identified. | `localization/test/locales.test.mjs`, baseline 9 passed; combined native SEO fixture passed on 1.2.2. |
| P10 Content Importer | Generic XML rejects nested source fields before the parser can silently drop markup and surrounding text. Escaped or CDATA text remains intact. Local input now requires a regular file. | `content-importer/test/importer.test.mjs`, exact ZIP 5 passed; native import/replay passed on 1.2.2. |
| P11 SEO Toolkit | Probe coverage now counts semantically inconclusive HTTP replies, including rate limits and unavailable servers. Legacy unchecked and redirect classifications remain compatible. | `seo-toolkit/test/plugin.test.mjs`, exact ZIP 9 passed; native discovery and localization composition passed on 1.2.2. |
| P12 Schema Builder | Malformed URLs retain structured diagnostics under the correct field path. Local CLI input uses nonblocking open before the existing regular-file validation. | `schema-builder/test/plugin.test.mjs`, exact ZIP 11 passed. |
| P13 Analytics | Reviewed referrer authorization, date retention, zero-filled rows, bounded query limits and browser allowlists. No high-confidence change identified. | `analytics/test/analytics.test.mjs`, baseline 7 passed. |

Verification commands included `npm --prefix ecosystem/packages/<slug> test`, `npm --prefix ecosystem/packages/<slug> run package`, and `node ecosystem/scripts/package-release.mjs verify <archive> <receipt>`. All six rebuilt archives passed detached verification and 58 archive-extracted tests. Stock Kujo 1.2.2 passed the native import, SEO discovery and localization regressions. Shared HTTP contract tests passed (2/2), with byte-identical helpers. No runtime efficiency claims were measured.

Remaining P05 boundary. Connector observations and sync now verify approved scheduled content. Native `backend/routes/entries.kujo` still independently promotes due entries without comparing a reviewed-content digest. An authorized CMS editor can change scheduled content before native publication. Preventing that publication requires a native scheduling/compose guard or restricting native writes to reviewed scheduled entries.

## P14–P26

Reviewed the product-depth baseline at `1a332eb1139e93d77d23cc52a13d930eda02bdbf`. Six packages needed focused changes. The work preserves existing routes, credentials, role boundaries and the shared HTTP modules. Provider and CMS scenarios used local fixtures.

| Package | Review and disposition | Passing exact ZIP tests |
|---|---|---:|
| P14 Newsletter | `src/store.mjs` filters previews, schedule audiences, pending confirmations and queued delivery through current segment configuration. The persistent restart case in `test/newsletter.test.mjs` keeps retired subscribers and unsubscribe history while preventing their delivery. | 9 |
| P15 Forms Builder | Reviewed `src/server.mjs` report paging, UTC bounds, role and reporter-credential separation, stale moderation revision handling and bounded metadata notifications. Existing contracts held in `test/forms.test.mjs`. | 7 |
| P16 Popup Builder | `src/config.mjs` treats a non-finite evaluation clock as invalid. `test/popup.test.mjs` proves the invalid clock cannot qualify a promotion and existing consent, route, schedule and connector checks still work. | 4 |
| P17 Social Publisher | Reviewed `src/server.mjs`, `src/store.mjs` and `src/service.mjs` for author/reviewer scope, active-catalog checks before delivery and ambiguous attempts. The exact Mastodon and Bluesky fixtures cover durable provider receipts and reconciliation. | 7 |
| P18 Search | Reviewed ranked-candidate bounds, read-time publication checks, public-field projection and explicit incomplete-result handling in `src/index.mjs` and `src/server.mjs`. Existing `test/search.test.mjs` behavior held. | 10 |
| P19 Campaign Manager | Reviewed `src/analytics.mjs` exact scope echoes, retention/window matching, comparison only for complete coverage and suppressed identifiers. `test/live-report.test.mjs` exercised the exact Analytics companion connector on loopback, including full conversion coverage and readiness cases. | 6 |
| P20 Reviews and Testimonials | Reviewed `src/server.mjs` revision guards in transactions, role scope and bounded eligibility roster. `test/reviews.test.mjs` preserved stale rejection and public visibility rules. | 4 |
| P21 Commerce | `src/orders.mjs` and `src/server.mjs` reconcile due reservations relevant to inventory reads, edits and checkout before using persisted stock. `test/commerce.test.mjs` proves stale version rejection, quantity reuse, unrelated order isolation and durable bounded progress at the 101st matching hold. Each request processes at most 100 before explicit retry. | 8 |
| P22 Payments | `src/store.mjs` preserves a known PaymentIntent when the provider omits it and rejects a conflicting identity before it updates receipts. `test/payments.test.mjs` demonstrates both behaviors with a fixture. | 7 |
| P23 Memberships | Reviewed `src/memberships.mjs` protected filters, public projection and grant expiry. `test/memberships.test.mjs` exercised manager scope and expiration without extra data access. | 4 |
| P24 Subscriptions | Reviewed `src/store.mjs` and `src/service.mjs` stale revision handling, provider reference binding and explicit revocation with prior tier history. `test/subscriptions.test.mjs` verified the existing safe paths. | 5 |
| P25 Digital Downloads | `src/server.mjs` rechecks current activation and entitlement in parallel after reading and verifying private bytes. The same gate covers both direct and claimed delivery. `test/downloads.test.mjs` flips entitlement during preparation and confirms no file response, allowance change or delivery history. | 3 |
| P26 Discounts and Coupons | `src/server.mjs` accepts the whole supported safe-integer monetary range in report filters and keeps pagination offset bounds. `scripts/verify-cms.mjs` exercises the upper valid value and following invalid value in exact installed CMS verification. | 4 |

### Exact candidate receipts

| Package | SHA-256 | ZIP bytes |
|---|---|---:|
| newsletter | `62bd0620ef81cd43a30548fc088d78420a59e6d922c397e5c36214cd9b94d00a` | 29055 |
| popup-builder | `d65149dee03d646562dd331f15177537798c54fdaed3e4b0bb51ac2c718752c6` | 17736 |
| commerce | `d5fab930787bec36cd7b05fefa87eed5702b78caeb9e248456499331c581ced9` | 22244 |
| payments | `68fb776f182f0aaad1f62c704caec65ff22a58697a94f98cbf544922cc770fef` | 33214 |
| digital-downloads | `562c4c714933b679be066ad765320dac2d2dd0f2caddcf3add2eae04d3c39a57` | 15447 |
| discounts-coupons | `1a4a9117bb5ccbfb8570d89d573d1bab515f8e277847ea90eaf4b1b01ae4c8fb` | 20876 |

`package-release.mjs verify` accepted all 13 archives and the Analytics companion archive. `npm test` ran 78 tests across the exact extracted packages with zero skips. Newsletter, Payments and Discounts also uploaded and activated their exact ZIPs using local Kujo 1.10.0 and passed `npm run test:cms`. Local Node was 26.12.1, with existing dependency installations linked solely for exact extracted tests that use them.

The Newsletter lifecycle lookup precedes each existing bounded worker batch. Work already admitted by an active lookup can finish if activation changes during that batch. The Digital Downloads recheck narrows the cross-service race to the time between the final authority result and response. No external providers or multi-version runtime claim was made in these local checks.

## P27–P38

Baseline `1a332eb`, branch `codex/cms-extension-ecosystem`. The review covered package runtime flow, browser/API inputs, report scope and consent, SQLite state/replay, projections, package scripts, documentation and behavioral evidence for P27–P38. Scope excluded production providers, global CMS, Studio and release publication. Public route and configuration names did not change. No dependency or common HTTP files changed.

| Package | Finding and result | Verification |
|---|---|---|
| P27 Shipping | Reviewed bounded shipment method/time/state queue and details projection, order-capability check, and versioned fulfillment updates. No additional confirmed defect in this pass. | Existing shipping tests |
| P28 Taxes | A 300-currency summary failed at the documented maximum. The aggregation now reads one extra bucket and rejects overflow only. Older receipts without provider metadata remain filterable. | `taxes/test/taxes.test.mjs` exercises 300, 301 and narrow currency selections |
| P29 Donations | Reviewed private history/bearer, status at a common expiry instant, exact campaign and currency, and settlement receipt deduplication. No additional confirmed defect in this pass. | Existing donations local checkout/settlement tests |
| P30 Affiliate Manager | Continuation could exceed its route's six-digit range, and the store had no equivalent validation. The store now rejects invalid starting offsets and returns a null continuation at the ceiling while preserving `truncated`. | `affiliate-manager/test/affiliates.test.mjs` exercises continuation and invalid offsets |
| P31 Bookings | Reviewed overlap selection, UTC range, bounded staff/service/state filters, schedule projection and confirmed booked minutes. No additional confirmed defect in this pass. | Existing bookings tests |
| P32 Events | A recycled registration ID caused old refunded tickets to override new paid/free roster state. Persist the latest association atomically with registration/refund and prefer a scoped indexed ticket lookup for old rows. An older row that previously changed to free after a refund lacks enough original evidence to reconstruct that transition before its first new registration. | `events/test/events.test.mjs` validates paid → refunded → free → paid, free cancellation, counts and opening prior schema. Native CMS install/activation and roster scenario pass |
| P33 Directories | Reviewed 300-entry bound, published projection, numeric filter/sort types and pagination. No additional confirmed defect in this pass. | Existing directories tests |
| P34 CRM | Reviewed owner conditions on contact rows and totals, cursor, tag/name filters and deleted receipt replay. No additional confirmed defect in this pass. | Existing CRM tests |
| P35 Lead Manager | Reviewed manager/owner scoping, before-cursor, summary, follow-up bounds and consented durable CRM delivery. No additional confirmed defect in this pass. | Existing Lead Manager tests |
| P36 Learning Management | Learners could see archived attempts but could not filter by a lesson key removed from the published outline. Historical scope now accepts a removed key only for the caller's own archived attempts. Current scope and permission behavior retain prior rules. | `learning-management/test/learning.test.mjs` tests removed and unknown keys and member isolation. Native pinned learning and Memberships scenario passes |
| P37 Community | Reviewed group authorization before discussion query, title predicates, profile-sharing projection, post-count bounds, moderation and version checks. No additional confirmed defect in this pass. | Existing community tests |
| P38 Comments | Reviewed moderation time/entry pagination and summaries, approval ancestry, escaped display and replays. No additional confirmed defect in this pass. | Existing comments tests |

Baseline and final commands used `node --test --test-concurrency=2 ecosystem/packages/{shipping,taxes,donations,affiliate-manager,bookings,events,directories,crm,lead-manager,learning-management,community,comments}/test/*.test.mjs` on Node 26.12.1. Baseline 55/55, final 57/57. Rebuilt four packages, checked detached receipts and byte equality of every ZIP member, and ran 18/18 tests from fresh extraction. Ran both extracted `scripts/verify-cms.mjs` scripts with `CMS_REPO` pointing at this checkout and local `KUJO_BIN`; both passed. `git diff --check` passed for affected scopes.

SQLite `EXPLAIN QUERY PLAN` for the P32 legacy roster classification predicate changed from a full ticket table scan with temporary ordering to a covering SQLite index lookup on registration and ticket state. No latency, memory or token impact was measured.

Affected candidate pins

- P28 `ca871184a6a7234c0791628899facb3fd9a357d4c7a7c42ad511007deee40948`
- P30 `ac0ba962fba2f82c7741baf0183bdf85f9d702d98cfc3b0aee13974ae7e5e17c`
- P32 `cc21515760a0529f436f6269943cde069da71d1c44d714fbcaf1f694bf9cf659`
- P36 `8195be37ce4bb1838930c856dbf435114946bbcfbe7cc3cefde6b2a4c901fdfb`


## P39–P50

| Plugin | What was checked and fixed | Evidence |
| --- | --- | --- |
| P39 Job Board | Protected applicant listing rejects ambiguous duplicate filters. Existing publication and reviewer scopes still apply. | `src/server.mjs`, `test/jobs.test.mjs`, `scripts/verify-cms.mjs` |
| P40 Client Portal | The JSON body reader accepted malformed UTF-8 by substituting a replacement character, which could change a stored message. Require UTF-8 before parsing inbound or CMS JSON. | `src/server.mjs`, `test/portal.test.mjs` |
| P41 Backup & Restore | Validate the physical destination parent before staging a restore and read the entire bounded receipt before parsing. Targets must remain outside the backup directory, and receipt encoding is checked. | `src/cli.mjs`, `test/backups.test.mjs` |
| P42 Security Center | A transport error on one anonymous probe discarded the whole authenticated review. Preserve unaffected evidence and report the failed check as inconclusive. | `src/server.mjs`, `test/security.test.mjs` |
| P43 Performance | Reviewed failure retention, route coverage, and policy digest comparisons against the existing report and cache invalidation contracts. | `src/measure.mjs`, `test/performance.test.mjs` |
| P44 Accessibility | Reviewed capped finding detection, visibility rules, and duplicate review IDs against browser component behavior. | `src/index.mjs`, `test/accessibility.test.mjs` |
| P45 Privacy Manager | Decimal coercion accepted alternate numeric formats and ambiguous audit pagination, and typoed scope flags silently selected a different queue. Enforce explicit boolean and decimal values. | `src/server.mjs`, `scripts/verify-cms.mjs` |
| P46 Activity Log | Reviewed bounded summary, cursor direction, recognized HTTP methods and projection of sanitized target IDs. | `src/audit.mjs`, `test/activity.test.mjs` |
| P47 Automation | Require a decimal run offset and report the end of the supported pagination range without emitting an unusable cursor. | `src/contracts.mjs`, `src/store.mjs`, `test/automation.test.mjs` |
| P48 AI Editorial Assistant | Validate the encoding of provider JSON before parsing so invalid bytes cannot silently change a proposed draft or corrupt evidence. | `src/server.mjs`, `test/proposals.test.mjs` |
| P49 Publishing House | Reviewed explicit confirmation, expected draft digest, and capped legacy reconciliation against the reviewed Factory artifact contract. | `src/handoffs.mjs`, `test/publishing-house.test.mjs` |
| P50 Agent Control Center | Read evidence through bounded repeated reads to accommodate partial regular-file reads while retaining the exact byte-length check. | `src/evidence.mjs`, `test/control.test.mjs` |

## Release verification

The source changes span `b2c5884`, `01730bc`, `b811bcc` and `bf5ef01`. They fix issues in 24 of the 50 individually reviewed packages. Both release certification modes passed at `bf5ef01`, covering all 99 mission records and 90 candidate archives. All 50 plugin ZIPs were rebuilt, matched their pinned SHA-256 receipts and passed 294 tests after fresh extraction. The shared HTTP contract passed both checks.

Both hosted acceptance jobs passed at the same source revision, including native CMS, connector compatibility and blueprint composition. [CMS expansion acceptance](https://github.com/kujolang/cms/actions/runs/48859673829)

## Compatibility and open risk

The follow-up retains the existing candidate versions and connector authority. Stronger validation and failure reporting apply at the reviewed boundaries. Packaging receipts identify the refreshed ZIPs; theme and blueprint scope comes from the existing release ledger.

The native CMS scheduler still admits a due status transition independently of the editorial content fingerprint. The workflow connector can identify changed content during its own review. A native enforcement change needs a compatibility decision for already queued entries and for callers that use the scheduler without the Editorial Workflow plugin. SignalBox records this issue as `sig_00de9db4-cfcd-4ec2-b895-85edb205853f`.

Functional coverage and one query-plan check are recorded above. There are no measured runtime, resource, or token savings claims for this pass.
