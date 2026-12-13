# Individual CMS plugin hardening sweep

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`, baseline `1ab347b7baa5c05e4cf1cabe6f83b9bce53dad29`. This pass reviewed all 50 expansion plugins in mission order. Kujo CMS, Node.js, SQLite and the package ZIP contracts are the main dependencies. The baseline passed 350 tests across the 50 extracted plugin ZIPs.

## Findings and corrections

| Priority | Boundary | Finding | Repair and evidence |
|---|---|---|---|
| P1 | Packaged native tests | Twenty-five standalone fixtures treated any HTTP service with an OK health reply as a ready CMS. Their CMS port reservations were released before any sibling test connector bound. This is the same fixture pattern corrected in Donations after the previous hosted smoke failure. Failed HTTP assertions could obscure the route and status when CMS did not return an error code. | Hold the reservation through sibling setup, prove CMS readiness through the authenticated plugin inventory with the fixture's own bearer, and report both the path and status for HTTP assertions. The runtime entry points and authorization rules retain their existing contracts. |
| P0 | Page Builder | An explicit `blocks: null` was interpreted as an absent document. Saving an empty replacement could return a no-op and leave corrupted metadata persisted. | Distinguish a missing property from an invalid stored document. The repair fixture verifies that an empty replacement creates a revision and preserves sibling metadata. |
| P1 | Content Importer | A changing content-type count across inventory pages could yield a false missing-type verdict or permit a preview against unstable data. | Require the reported total to stay consistent across continuing pages. The regression tests both a falling total with a present target and an empty final page. |
| P1 | SEO Toolkit | A navigation count below the number of returned items could still be reported as complete. That allowed an orphan recommendation based on incoherent navigation evidence. | Reject negative or insufficient totals and mark navigation unavailable and truncated in the audit. |
| P1 | Directories | A listing excerpt could end mid-emoji at either the 220-character draft boundary or the 500-character public projection boundary. | Keep the code-unit ceilings and remove a split character as a unit. The tests cover both boundaries. |
| P1 | Performance | Waiting for stream cancellation after the hard size cap could delay the result indefinitely. | Retain the capped measurement, initiate cleanup independently and release the reader lock. A regression uses a cancellation promise deliberately held open. |
| P1 | Accessibility | A review update could select the first matching duplicate page or finding and leave other copies with an ambiguous status. | Require one matching report group and one finding key before changing review state. The test covers both duplicate cases and a successful update. |

## Individual review ledger

Each row names the implementation examined and the primary workflow or invariant checked. The exact archive gate exercises every package. “Native fixture” identifies a change to the package's portable native verification in this pass.

| Plugin | Implementation and workflow | This pass |
|---|---|---|
| P01 Content Blocks | `blocks.mjs` validates nested portable content and renders semantic markup and authored presentation. | Reviewed block shape and theme rendering. |
| P02 Page Builder | `pages.mjs` preserves draft metadata and verifies the expected revision before native compose. | Explicit null-document repair. |
| P03 Custom Fields | `cms.mjs` checks type and relation evidence before applying field values to the draft. | Native fixture. |
| P04 Content Models | `models.mjs` pages the CMS inventory and checks versioned field migration evidence. | Reviewed repeatable previews and native migrations. |
| P05 Editorial Workflow | `workflow.mjs` binds author approval and pending schedules to reviewed draft content. | Native fixture. |
| P06 Content Templates | `templates.mjs` validates and substitutes governed placeholders into an isolated draft. | Native fixture. |
| P07 Media Manager | `collections.mjs` scopes reads, versions changes and uses SQLite transactions for collection order. | Native fixture. |
| P08 Redirect Manager | `store.mjs` reviews rules before atomic replacement and produces bounded miss evidence. | Native fixture. |
| P09 Localization | `locales.mjs` resolves editorial variants, public canonical URLs and fallback navigation. | Native fixture. |
| P10 Content Importer | `import.mjs` resolves required types before draft checks and retains receipts during replay. | Refuse a changing type inventory. |
| P11 SEO Toolkit | `discovery.mjs` projects bounded menu and sitemap evidence into the link audit. | Refuse incoherent menu totals. |
| P12 Schema Builder | `index.mjs` validates portable JSON-LD and omits invalid or unpublishable markup. | Reviewed entry preview and public markup. |
| P13 Analytics | `dashboard.mjs` keeps access in memory, discards stale replies and follows report offsets. | Reviewed scoped reports and browser export. |
| P14 Newsletter | `store.mjs` binds double opt-in, unsubscribes and provider receipts to delivery state. | Native fixture. |
| P15 Forms Builder | `form.mjs` normalizes values and enforces visibility and validation against the published revision. | Native fixture. |
| P16 Popup Builder | `config.mjs` validates targeting, consent, caps and scheduled start and end boundaries. | Reviewed campaign eligibility and authored presentation. |
| P17 Social Publisher | `service.mjs` checks approved source content and tracks provider dispatch and ambiguous sends. | Native fixture. |
| P18 Search | `frontend.mjs` projects bounded public searches and preserves upstream errors. | Native fixture. |
| P19 Campaign Manager | `analytics.mjs` validates reporting windows, requested filters and retention before computing comparisons. | Reviewed attribution scope and incomplete evidence. |
| P20 Reviews & Testimonials | `views.mjs` renders only the moderated public projection and keeps appearance tied to the collection. | Native fixture. |
| P21 Commerce | `orders.mjs` handles hold creation, scoped checkout receipts and stock release. | Reviewed versioned order and inventory state. |
| P22 Payments | `service.mjs` verifies receipts and reconciles order and refund state with Commerce. | Native fixture. |
| P23 Memberships | `memberships.mjs` scopes grants and revocations to the correct subscription and rejects stale receipts. | Native fixture. |
| P24 Subscriptions | `service.mjs` serializes work by subscription and reconciles delivery with Memberships. | Native fixture. |
| P25 Digital Downloads | `claims.mjs` validates grant state and atomically counts verified deliveries. | Reviewed paid claims and expiry. |
| P26 Discounts & Coupons | `discounts.mjs` computes exact arithmetic and binds replay and redemption to the reviewed quote. | Native fixture. |
| P27 Shipping | `fulfillment.mjs` maintains shipment transitions and private, filtered operator queues. | Reviewed fulfillment and queue boundaries. |
| P28 Taxes | `records.mjs` scopes stored receipt history and summarizes currency groups without combining units. | Reviewed quote receipt and history coverage. |
| P29 Donations | `store.mjs` projects private contributions and reconciles invoice receipts. | Confirmed the previously fixed native fixture already uses the stronger readiness contract. |
| P30 Affiliate Manager | `attribution.mjs` ties conversion evidence to the qualifying program and verified Commerce line. | Reviewed attribution and commission arithmetic. |
| P31 Bookings | `schedule.mjs` checks availability, time zone offsets, service duration and staff closures. | Native fixture. |
| P32 Events | `events.mjs` governs capacity and settlement-backed registration state. | Native fixture. |
| P33 Directories | `index.mjs` builds typed listing drafts and filters published rows for public search. | Preserve full Unicode scalars at excerpt bounds. |
| P34 CRM | `crm.mjs` scopes contact visibility, retention and source replay. | Native fixture. |
| P35 Lead Manager | `leads.mjs` tracks follow-up queues and shares retries of a CRM intake. | Native fixture. |
| P36 Learning Management | `learning.mjs` ties entitlement and required quiz evidence to lesson progression. | Native fixture. |
| P37 Community | `community.mjs` separates group eligibility, visibility and moderation state. | Native fixture. |
| P38 Comments | `comments.mjs` resolves public replies only through approved ancestry. | Reviewed moderation and bounded display. |
| P39 Job Board | `jobs.mjs` validates current consent and restricts applicant evidence to the named job. | Native fixture. |
| P40 Client Portal | `workspace.mjs` scopes browser operations, strict form decoding and private file requests to the account. | Reviewed assignment and file verification. |
| P41 Backup & Restore | `cli.mjs` verifies snapshot and receipt bytes and requires an explicit new restore destination. | Reviewed receipt diagnostics and no-overwrite recovery. |
| P42 Security Center | `review.mjs` validates and projects dependency and role evidence for operator review. | Reviewed bounded evidence and safe reporting. |
| P43 Performance | `measure.mjs` samples configured paths, measures defined units and projects unavailable results. | Keep capped results when cancellation is pending. |
| P44 Accessibility | `index.mjs` identifies findings and carries reviewed state only across a stable page and identity. | Refuse ambiguous direct review updates. |
| P45 Privacy Manager | `privacy.mjs` scopes review requests, signed retention previews and export actions. | Native fixture. |
| P46 Activity Log | `audit.mjs` projects approved fields and keeps cursor direction and aggregate counts explicit. | Reviewed operator views, audit redaction and checkpoint filters. |
| P47 Automation | `service.mjs` controls queue leases, approvals and bounded Dispatch evidence. | Native fixture. |
| P48 AI Editorial Assistant | `proposals.mjs` binds output citations to authorized source identities. | Reviewed proposal and evidence handling. |
| P49 Publishing House | `factory.mjs` verifies content-addressed Factory handoffs against their pinned release. | Reviewed draft projection and evidence parsing. |
| P50 Agent Control Center | `evidence.mjs` reads bounded local receipts and limits the projection to the authorized assignment. | Native fixture. |

## Compatibility

All candidates remain at 1.0.0. The 31 touched packages were rebuilt with updated detached receipts. Persisted data formats, ability names, CLI entry points, configuration, version pins and dependencies were retained. The Page Builder repair uses the existing revision API. The import, SEO and accessibility checks now surface inconsistent input as an explicit error or unavailable evidence. Changes to standalone native tests are confined to test startup and diagnostics.

The audit covered runtime, test and packaging entry points, use of native CMS and SQLite, decoded input limits, operator and public authorization, restart and replay behavior, report context and failure visibility. Package-local fixture code remains independently runnable from each ZIP. Verification uses isolated CMS and connector fixtures. No cross-repository code change or migration is required.

## Verification

The package implementation commits are `8804dd6` and `7bbc31a`. Verification tooling changes are in `a1d6d76` and `651e98a`.

- Five new probes failed on the starting source, including a pending cancellation that exhausted the test deadline. All 51 focused cases across the six runtime packages passed after the fixes.
- Candidate plugin ZIPs total 1,095,129 bytes, up from 1,091,426. No version changes or dependency additions were needed.
- The first local archive and native runs encountered storage exhaustion. The archive runner now retains only the active package and the pinned Analytics companion needed by Campaign Manager. On this candidate, the maximum nominal uncompressed package payload held at once falls from 2,901,070 to 174,473 bytes. This is a bound from ZIP entries, excluding runtime temporary data and filesystem allocation overhead. Both extraction drivers are now noninteractive, so an unzip write failure cannot wait for input.

- The locally recovered exact-archive run passed 356 tests across all 50 plugin ZIPs. Initial archive and native attempts could not complete on the system volume under storage pressure. The hosted run also passed all 356 archive tests and all 30 exact native runtime cases.
- Strict certification matched all 90 artifact pins and certified all 99 missions. Hosted compatibility and composition passed 260 tests, with two optional retained Factory cases skipped. The hosted native core gate passed. [Hosted verification](https://github.com/kujolang/cms/actions/runs/49148055976)
