# CMS Expansion package hardening review

Reviewed `kujolang/cms` on `codex/cms-extension-ecosystem` at source commit `c85c2797a168dcb050e6f65a18c8b6e7a2e936f3`. The Git worktree was clean at intake. The review covers all 30 expansion themes and 50 expansion plugins, their shared theme runtime and their intake and verification contracts. Blueprints, legacy Field Notes and Contact Form packages, live providers, and Studio implementation are outside this review. Core CMS and Studio are integration dependencies. The ending implementation SHA is the same as the starting SHA.

## Baseline and limits

- Node 26.13.1 passed all 80 package test commands and all 212 reported test cases. All 80 independent rebuilds matched the checked-in archive SHA-256 receipts. The 516 tracked extension JavaScript files passed `node --check`. The full release artifact checker passed with 99 missions certified and no invalid artifacts.
- The hosted acceptance run at the exact starting SHA passed both jobs. It exercised 113 compositions, skipped two that use local fixtures, and passed all 30 native ZIP lifecycle cases. The saved local baseline includes 115 of 115 compositions and 30 of 30 native package checks. All 30 themes booted under the separately retained isolated deployment matrix. [Hosted acceptance](https://github.com/kujolang/cms/actions/runs/48386835403) · [Theme deployment evidence](../../ecosystem/evidence/theme-deployment-2026-12-09.json)
- This pass verified source boundaries and representative behaviors. It did not requalify production Stripe accounts, publication credentials, browser assistive technologies, or the standalone Software Factory. No new integration or browser suite run was needed to validate report-only changes. Registry advisory results reflect the time and configured npm registry used for this review.

## Prioritized findings

| ID | Priority | Area | Finding and evidence | Recommended action | Status |
| --- | --- | --- | --- | --- | --- |
| H01 | P0 | T01 Dispatch, T02 Editorial | Public bylines emit the stored author key, while both author routes apply the shared content-slug rule. A synthetic Dispatch request for a one-digit author ID returned 404, while a two-digit author ID returned 200. The shared CMS client also drops the author filter for a one-digit key, despite the core API accepting it. [Byline](../../ecosystem/packages/_theme-kit/html.mjs#L31) · [CMS filter](../../ecosystem/packages/_theme-kit/cms.mjs#L50) · [Dispatch](../../ecosystem/packages/dispatch-theme/app/theme.mjs#L119) · [Editorial](../../ecosystem/packages/editorial-theme/app/theme.mjs#L123) · [Core filter](../../backend/routes/entries.kujo#L329) | Validate author keys separately from entry slugs. Verify existing contributor profiles and archive results for short and normal keys. | Open, reproduced on loopback |
| H02 | P1 | P41 Backup & Restore | Recovery checks the approved digest before a separate native restore and then links the staged file into place. It never compares the staged bytes with the approved digest. Source review shows that replacing a snapshot and its matching receipt between these operations could break the confirmation invariant in a workspace with concurrent authorized maintenance. The affected folder is operator-owned and private. [Package recovery](../../ecosystem/packages/backup-restore/src/cli.mjs#L91) · [Native restore](../../scripts/restore-db.sh#L36) | Restore from a pinned staged copy and verify the exact digest of the staged bytes before publication. Test ordinary snapshot replacement during an isolated recovery fixture. | Open, source-supported |
| H03 | P1 | P13 Analytics | Retention cleanup runs at startup and during collection or an authorized report. An in-memory clock test backed by a temporary SQLite file showed a one-day-retention row still physically present after two idle days. An authorized report removed it. [Retention call sites](../../ecosystem/packages/analytics/src/server.mjs#L73) · [Operator documentation](../../ecosystem/packages/analytics/README.md) | Add a bounded scheduled sweep or document request-driven expiry explicitly and provide an operator cleanup procedure. Exercise idle time and clean shutdown. | Open, reproduced on loopback |
| H04 | P1 | Theme detail navigation | Archive, Academy, Blueprint and Market derive related content from the latest global 200 records and then filter locally. Related content can disappear after unrelated entries push it outside the window. The relationship detail views drop the truncation flag. Backstage, Byline, Thread, Supply, Merchant, Counsel and Ledger have similar bounded relationship lookups. [Shared bound](../../ecosystem/packages/_theme-kit/cms.mjs#L96) · [Archive](../../ecosystem/packages/archive-theme/app/theme.mjs#L43) · [Academy](../../ecosystem/packages/academy-theme/app/theme.mjs#L58) · [Blueprint](../../ecosystem/packages/blueprint-theme/app/theme.mjs#L53) · [Market](../../ecosystem/packages/market-theme/app/theme.mjs#L44) | Use a server-side relationship filter with pagination, or expose the bounded results consistently where the CMS contract cannot yet filter. Protect course and gallery navigation with a dataset exceeding 200 entries. | Open, source-supported |
| H05 | P1 | Shared theme request overhead | A Dispatch archive with two configured menus made six upstream requests per render, four for settings and navigation and two for entries and taxonomy. The shared theme runtime loads settings and navigation before calling the page renderer, including for paths the theme then rejects. [Render path](../../ecosystem/packages/_theme-kit/server.mjs#L80) · [Menu requests](../../ecosystem/packages/_theme-kit/cms.mjs#L77) | Evaluate a batched public presentation endpoint or lazy presentation loading. Measure CMS requests and latency with identical content. Preserve site isolation, freshness and current fallback behavior. | Open, request count measured |
| H06 | P1 | Theme build validation | The shared packager uses Python assertions for version, ZIP entry count, source path and size, and manifest coverage checks. Journal's separate packager also uses assertions for path, entry count and archive size checks. That validation is inactive under Python optimization. The pinned release workflow runs normal Python and separately verifies package receipts. [Shared ZIP builder](../../ecosystem/packages/_theme-kit/package.py#L12) · [Journal ZIP builder](../../ecosystem/packages/journal-theme/scripts/package.py#L29) | Convert release invariants to explicit errors with file or manifest context. Keep build output and accepted archive layout compatible and add a negative fixture for each packager. | Open, source-supported |
| H07 | P2 | Plugin HTTP helper maintenance | 29 plugin `src/http.mjs` files are two byte-identical groups of 27 and two. Release ZIPs remain self-contained. Maintaining the same transport behavior separately raises the chance that fixes diverge or reach only one connector family. [Newsletter helper](../../ecosystem/packages/newsletter/src/http.mjs) · [Search helper](../../ecosystem/packages/search/src/http.mjs) | Evaluate a build-time shared source or parity check. Preserve the two existing contracts and bundled stand-alone helpers. | Open, measured |
| H08 | P2 | P18 Search work amplification | Ranked lookup verifies up to 25 records in batches of five through the CMS. This protects against stale publication or exclusion state. The connector has a bounded candidate set and request deadlines. [Search verification](../../ecosystem/packages/search/src/index.mjs#L172) | Measure downstream request volume on stale and duplicate-heavy datasets. Consider a CMS batch verification route only if the data supports one. Retain the live eligibility check. | Needs production-shaped measurements |

## Checklist coverage

| Phase | Review evidence and applicable limits |
| --- | --- |
| 0. Scope and ground truth | Source paths, package scripts, manifests, archive receipts, native compatibility and external contracts were matched against the 80-package inventory below. |
| 1. Baseline | Local package tests, static syntax verification, archive checks and exact-source hosted evidence are recorded above and below. |
| 2. Complexity | Inspected shared themes and independent Journal, connector transport copies, body parsers, package steps and per-package feature modules. H07 records the measured duplication. |
| 3. Runtime | Inspected page/data call patterns, batched Search verification, synchronous SQLite work, polling and bounded queries. H04, H05 and H08 capture supported findings. No production load test was conducted. |
| 4. Resources | Inspected response/request bounds, connection and retry limits, file buffers, job shutdown, retention and backup staging. H02 and H03 identify actionable lifecycle behavior. |
| 5. Agent context | Reviewed the AI Editorial Assistant’s bounded, tool-free model request, Automation’s signed admission and grouped retries, Publishing House’s pinned Factory check and Agent Control Center’s bounded evidence projection. These are server/agent integration packages. The other packages primarily expose CMS manifests and browser/connector responses. There is no model-context baseline for ordinary themes. |
| 6. Output | Checked bounded reports, pagination, status summaries, CLI output, receipt files and fixture logs. Archive digests and package summaries are appropriate release receipts. Search and analytics expose truncation. H04 identifies detail paths that lose it. |
| 7. Failures | Inspected timeout/redirect rules, publish and payment recovery tests, report authorization, and fallback rendering. H01–H03 record correctness gaps outside the positive release matrix. |
| 8. Security | Examined public-only rendering, private downloads, operator/session boundaries, body and archive limits, CMS activation and one-time approvals, sandbox payments, and scoped provider traffic. This was a source-led defensive review with normal-use fixtures. No exploit, attack simulation, or live-provider testing was performed. |
| 9. State | Examined checkout and stock holds, signed replay, approvals, booking and event concurrency, staged backups and retention. Caches and state transitions received focused source review where present. |
| 10. Contracts | Checked manifest/runtime classifications, public route gates, operator APIs, CLI commands and detached receipts. H01 is an inconsistent public route contract. |
| 11. Supply chain | Inventoried all package dependencies and built detached archives. Only Payments and Subscriptions declare external npm dependencies, both through pinned `@kujolang/commerce`. The npm registry reported zero production advisories for their lockfiles at review time. H06 covers package validation. |
| 12. Tests | Re-ran all 80 package suites. The per-package ledger names the runtime paths and unit coverage. Unavailable live and external checks remain outside the demonstrated evidence. |
| 13. CI | Inspected the pinned runtime setup, all-package build/test loop, detached artifact checks, browser fixtures and exact-archive lifecycle matrix. H06/H07 are candidates for additional stable follow-up checks. |
| 14. Documentation | Compared package command declarations and representative administrator flows to implementation. H03 records the retention behavior that needs operational clarification. |
| 15. Agent developer experience | Stable manifest keys, separate package commands, Ability projection, SHA receipts and direct evidence links support selective discovery. H07 is the main cross-package maintenance issue. |
| 16. Dead weight | Kept helpers, demo content, fixtures and compatibility paths in scope until their consumers can be proven absent. Stand-alone copies in ZIPs and Search's live publication verification are intentional. |

## Measured efficiency

- Theme archives total 6,131,522 bytes and range from 90,962 to 724,266 bytes. Plugin archives total 911,690 bytes and range from 7,035 to 31,429 bytes. Twenty-nine themes bundle the shared theme kit. Journal uses its own delivery/runtime implementation.
- The 20-response Dispatch loopback sample recorded six upstream requests on every archive render. It used Node 26.13.1, a same-process synthetic CMS, two configured menus and one warm-up request. Sample p50 was 7.1 ms and p95 was 10.5 ms. These figures describe the fixture, not a production service-level estimate.
- No source changes were made, so there is no before/after performance claim. Production memory usage, tail latency and model token consumption were not measured.

## Changes, compatibility and follow-ups

This is a review. APIs, CLI behavior, file formats, schemas, runtime configuration, environment variables and consumer behavior remain at the reviewed commit. No production operation, package publication, or payment was performed. The proposed theme-kit fixes would require rebuilding and repinning affected theme archives. Any native relationship or eligibility batching needs a CMS API design and would require compatibility checks against existing consumers. No changes are required in Studio or another repository to land the initially proposed local fixes. P2 candidates should follow the confirmed correctness and retention work. There is no P3 churn proposed.

## Verification commands

```sh
for manifest in ecosystem/packages/*/package.json; do
  npm --prefix "${manifest%/package.json}" test
done
git ls-files -z 'ecosystem/packages/*.mjs' 'ecosystem/packages/*.js' |
  xargs -0 -P 4 -n 1 node --check
node ecosystem/scripts/certify.mjs --artifact-check --summary
npm --prefix ecosystem/packages/payments audit --omit=dev --json
npm --prefix ecosystem/packages/subscriptions audit --omit=dev --json
```

The independent build ran `npm --prefix "$dir" run package` for all 80 scopes in a disposable copy of `git archive HEAD ecosystem/packages`. Journal publishes a `.sha256` sidecar and was compared by hashing its resulting ZIP directly. The package coverage ledger records the resulting digest comparisons. Full commands and individual test logs were kept outside the repository in the review scratch directory. Hosted and retained local evidence supply the integration baseline.

## SignalBox follow-up

| Finding | Capture ID | Signal ID |
| --- | --- | --- |
| H01 Contributor archives | `cap_66708221-10f3-46c7-ac6a-f292a8b00c2c` | `sig_a6558c73-8bf8-4bd8-add4-9cd3273ff79f` |
| H02 Staged recovery digest | `cap_7248806d-d405-4839-98fd-b301b091465d` | `sig_ee5d0a04-c315-4c8e-aede-4108b1a3813e` |
| H03 Idle analytics retention | `cap_7c2bebac-fc68-45f5-9423-ad15f222c668` | `sig_e9d39dfe-dd4f-478d-8586-b3f14b658344` |

Exact ID and concept retrieval both passed in project `cms`. Deduplication found no existing matching items. Routine passing checks, unmeasured performance claims and lower-impact follow-ups stay in this audit.

## Package-by-package ledger

The focused implementation link identifies the primary route or module read for that package. All rows inherit the applicable shared checks above. Unit counts are from the local run. An empty package-specific finding column means the bounded review recorded no package-specific finding, and does not establish comprehensive security coverage.

### Themes

| Package | Focused implementation review | Unit tests | Rebuilt ZIP | Finding |
| --- | --- | ---: | --- | --- |
| T01 Dispatch | [Breaking and lead ranking, public section and author archives](../../ecosystem/packages/dispatch-theme/app/theme.mjs#L8) | 2 | Exact match | H01, H05 |
| T02 Editorial | [Issue, contributor and category projections, public discovery](../../ecosystem/packages/editorial-theme/app/theme.mjs#L8) | 4 | Exact match | H01 |
| T03 Journal | [Independent SSR, server-side archive paging and discovery forwarding](../../ecosystem/packages/journal-theme/server.mjs#L31) | 6 | Exact match | H06, independent packager |
| T04 Byline | [Books, review relationships, speaking appearances and safe destinations](../../ecosystem/packages/byline-theme/app/theme.mjs#L8) | 1 | Exact match | H04 |
| T05 Signal | [Issue archives, teasers and newsletter destinations](../../ecosystem/packages/signal-theme/app/theme.mjs#L7) | 1 | Exact match | — |
| T06 Frequency | [Show and host relationships, audio links and episode archives](../../ecosystem/packages/frequency-theme/app/theme.mjs#L9) | 1 | Exact match | — |
| T07 Archive | [Collections, image order, project relationships and full image links](../../ecosystem/packages/archive-theme/app/theme.mjs#L8) | 1 | Exact match | H04 |
| T08 Index | [Versioned navigation, heading anchors, search and guides](../../ecosystem/packages/index-theme/app/theme.mjs#L12) | 1 | Exact match | — |
| T09 Foundation | [Services, locations, team and FAQ rendering](../../ecosystem/packages/foundation-theme/app/theme.mjs#L12) | 1 | Exact match | — |
| T10 Tradesman | [Service areas, quote and booking destinations, and private paths](../../ecosystem/packages/tradesman-theme/app/theme.mjs#L14) | 2 | Exact match | — |
| T11 Counsel | [Practice areas, attorney relationships and safe intake](../../ecosystem/packages/counsel-theme/app/directory.mjs#L5) | 1 | Exact match | H04 |
| T12 Practice | [Provider, service and location directory delivery](../../ecosystem/packages/practice-theme/app/directory.mjs#L5) | 1 | Exact match | — |
| T13 Ledger | [Advisory services, related advisors and appointments](../../ecosystem/packages/ledger-theme/app/directory.mjs#L5) | 1 | Exact match | H04 |
| T14 Agency | [Case evidence, services, team and enquiry links](../../ecosystem/packages/agency-theme/app/theme.mjs#L9) | 1 | Exact match | — |
| T15 Blueprint | [Project collections and filtered relationship navigation](../../ecosystem/packages/blueprint-theme/app/theme.mjs#L12) | 1 | Exact match | H04 |
| T16 Estate | [Typed property filter and agent/inquiry projections](../../ecosystem/packages/estate-theme/app/theme.mjs#L12) | 2 | Exact match | — |
| T17 Supply | [Product and category relationships and same-origin checkout](../../ecosystem/packages/supply-theme/app/store.mjs#L7) | 2 | Exact match | H04 |
| T18 Thread | [Bounded client bag and validated purchasable variants](../../ecosystem/packages/thread-theme/public/cart.js#L5) | 3 | Exact match | H04 |
| T19 Merchant | [Product relationships and fixed-origin checkout](../../ecosystem/packages/merchant-theme/app/store.mjs#L7) | 2 | Exact match | H04 |
| T20 Digital Goods | [Digital product projection and protected checkout destination](../../ecosystem/packages/digital-goods-theme/app/store.mjs#L7) | 2 | Exact match | — |
| T21 Table | [Venue hours, reservations and public directory routing](../../ecosystem/packages/table-theme/app/directory.mjs#L5) | 1 | Exact match | — |
| T22 Market | [Vendor-to-listing relationship and published-only market routes](../../ecosystem/packages/market-theme/app/store.mjs#L7) | 1 | Exact match | H04 |
| T23 Backstage | [Track and album relationships, audio and venue details](../../ecosystem/packages/backstage-theme/app/theme.mjs#L16) | 3 | Exact match | H04 |
| T24 Venue | [Public venue and show schedule projections](../../ecosystem/packages/venue-theme/app/directory.mjs#L5) | 1 | Exact match | — |
| T25 Collective | [Membership tier display and gated teaser projection](../../ecosystem/packages/collective-theme/app/theme.mjs#L15) | 2 | Exact match | — |
| T26 Academy | [Lesson/instructor relationships and enrollment teaser boundaries](../../ecosystem/packages/academy-theme/app/theme.mjs#L8) | 2 | Exact match | H04 |
| T27 Cause | [Public campaign projection, donation destination and bad configuration fallback](../../ecosystem/packages/cause-theme/app/theme.mjs#L17) | 2 | Exact match | — |
| T28 Athletic | [Class listings and training schedules](../../ecosystem/packages/athletic-theme/app/directory.mjs#L5) | 1 | Exact match | — |
| T29 Launchpad | [Product, FAQ and CTA validation](../../ecosystem/packages/launchpad-theme/app/theme.mjs#L22) | 2 | Exact match | — |
| T30 Studio | [Project galleries, contact links and work history](../../ecosystem/packages/studio-theme/app/theme.mjs#L8) | 1 | Exact match | — |

### Plugins

| Package | Focused implementation review | Unit tests | Rebuilt ZIP | Finding |
| --- | --- | ---: | --- | --- |
| P01 Content Blocks | [Semantic rendering, nesting limit and HTML/URL handling](../../ecosystem/packages/content-blocks/src/blocks.mjs#L20) | 3 | Exact match | — |
| P02 Page Builder | [Draft save, revision and compare-before-write behavior](../../ecosystem/packages/page-builder/src/pages.mjs#L10) | 1 | Exact match | — |
| P03 Custom Fields | [Schema bounds, reference paths and strict typing](../../ecosystem/packages/custom-fields/src/fields.mjs#L25) | 4 | Exact match | — |
| P04 Content Models | [Portable draft schema, conflict handling and migration restrictions](../../ecosystem/packages/content-models/src/models.mjs#L12) | 2 | Exact match | — |
| P05 Editorial Workflow | [Approval roles, content digest binding and uncertain-publish recovery](../../ecosystem/packages/editorial-workflow/src/workflow.mjs#L20) | 5 | Exact match | — |
| P06 Content Templates | [One-pass expansion and validated template variables](../../ecosystem/packages/content-templates/src/templates.mjs#L10) | 4 | Exact match | — |
| P07 Media Manager | [File size/type validation and supported reference scanning](../../ecosystem/packages/media-manager/src/media.mjs#L15) | 3 | Exact match | — |
| P08 Redirect Manager | [Atomic import, idempotence and bounded 404 reporting](../../ecosystem/packages/redirect-manager/src/store.mjs#L11) | 5 | Exact match | — |
| P09 Localization | [Publication-only projection, cached readiness and fresh public variants](../../ecosystem/packages/localization/src/server.mjs#L19) | 4 | Exact match | — |
| P10 Content Importer | [Bounded format conversion, dry-run and exact-draft import](../../ecosystem/packages/content-importer/src/import.mjs#L9) | 3 | Exact match | — |
| P11 SEO Toolkit | [Same-site discovery, canonical resolution and controlled probing](../../ecosystem/packages/seo-toolkit/src/discovery.mjs#L6) | 4 | Exact match | — |
| P12 Schema Builder | [Model-specific validation and safe JSON-LD serialization](../../ecosystem/packages/schema-builder/src/index.mjs#L39) | 3 | Exact match | — |
| P13 Analytics | [Consent-aware aggregate admission, reporting and physical data retention](../../ecosystem/packages/analytics/src/server.mjs#L17) | 2 | Exact match | H03 |
| P14 Newsletter | [Consent generation, outbox leasing, unsubscribe and signed receipts](../../ecosystem/packages/newsletter/src/store.mjs#L16) | 7 | Exact match | — |
| P15 Forms Builder | [Typed input, retention preview, quotas and signed notifications](../../ecosystem/packages/forms-builder/src/server.mjs#L23) | 4 | Exact match | — |
| P16 Popup Builder | [Scoped configuration, bounded display rules and activation](../../ecosystem/packages/popup-builder/src/client.mjs#L9) | 2 | Exact match | — |
| P17 Social Publisher | [Review-bound delivery, ambiguity recovery and deactivation](../../ecosystem/packages/social-publisher/src/service.mjs#L8) | 6 | Exact match | — |
| P18 Search | [Atomic full index refresh and live public eligibility validation](../../ecosystem/packages/search/src/index.mjs#L15) | 6 | Exact match | H08 |
| P19 Campaign Manager | [Scoped attribution and distinct landing/conversion reporting](../../ecosystem/packages/campaign-manager/src/index.mjs#L5) | 2 | Exact match | — |
| P20 Reviews & Testimonials | [Moderated publication, evidence receipt and limit enforcement](../../ecosystem/packages/reviews-testimonials/src/server.mjs#L25) | 3 | Exact match | — |
| P21 Commerce | [Stock hold admission, replay and authorized fulfillment](../../ecosystem/packages/commerce/src/orders.mjs#L13) | 4 | Exact match | — |
| P22 Payments | [Sandbox checkout, out-of-order observations, refunds and durable delivery](../../ecosystem/packages/payments/src/service.mjs#L6) | 5 | Exact match | — |
| P23 Memberships | [Entitlement state, revocation/idempotence and private resources](../../ecosystem/packages/memberships/src/memberships.mjs#L20) | 4 | Exact match | — |
| P24 Subscriptions | [Versioned enrollment, active attempts and subscription references](../../ecosystem/packages/subscriptions/src/store.mjs#L9) | 4 | Exact match | — |
| P25 Digital Downloads | [Paid-owner file gating, refund recheck and bounded delivery](../../ecosystem/packages/digital-downloads/src/server.mjs#L15) | 2 | Exact match | — |
| P26 Discounts & Coupons | [Integer money math, quota and redemption replay](../../ecosystem/packages/discounts-coupons/src/discounts.mjs#L20) | 4 | Exact match | — |
| P27 Shipping | [Versioned fulfillment and ordered transitions](../../ecosystem/packages/shipping/src/fulfillment.mjs#L9) | 2 | Exact match | — |
| P28 Taxes | [Immutable tax evidence, replay and exact monetary totals](../../ecosystem/packages/taxes/src/records.mjs#L6) | 3 | Exact match | — |
| P29 Donations | [Settlements, invoice deduplication and private receipt bounds](../../ecosystem/packages/donations/src/store.mjs#L8) | 4 | Exact match | — |
| P30 Affiliate Manager | [Signed referrals, bounded reports and settlement versioning](../../ecosystem/packages/affiliate-manager/src/attribution.mjs#L16) | 2 | Exact match | — |
| P31 Bookings | [Time-zone transitions and schedule/time-window validation](../../ecosystem/packages/bookings/src/schedule.mjs#L13) | 3 | Exact match | — |
| P32 Events | [Published event projection, reservation capacity and idempotence](../../ecosystem/packages/events/src/events.mjs#L28) | 3 | Exact match | — |
| P33 Directories | [Typed directories, published search and draft-only submissions](../../ecosystem/packages/directories/src/index.mjs#L10) | 2 | Exact match | — |
| P34 CRM | [Owner-scoped updates, source deduplication and retention](../../ecosystem/packages/crm/src/crm.mjs#L17) | 3 | Exact match | — |
| P35 Lead Manager | [Pending receipt recovery and owner-scoped qualification](../../ecosystem/packages/lead-manager/src/leads.mjs#L20) | 2 | Exact match | — |
| P36 Learning Management | [Private progress, versioned quiz completion and certificates](../../ecosystem/packages/learning-management/src/learning.mjs#L15) | 3 | Exact match | — |
| P37 Community | [Current membership, bounded reads and moderated visibility](../../ecosystem/packages/community/src/community.mjs#L15) | 3 | Exact match | — |
| P38 Comments | [Approved ancestry, expiry of allowances and replay receipt](../../ecosystem/packages/comments/src/comments.mjs#L15) | 2 | Exact match | — |
| P39 Job Board | [Scoped application access and retention](../../ecosystem/packages/job-board/src/jobs.mjs#L9) | 3 | Exact match | — |
| P40 Client Portal | [Private staged files, ownership and changed-content rejection](../../ecosystem/packages/client-portal/src/files.mjs#L6) | 4 | Exact match | — |
| P41 Backup & Restore | [Snapshot verification, temporary recovery and atomic publication](../../ecosystem/packages/backup-restore/src/cli.mjs#L11) | 1 | Exact match | H02 |
| P42 Security Center | [Projected defensive findings without raw evidence disclosure](../../ecosystem/packages/security-center/src/review.mjs#L5) | 1 | Exact match | — |
| P43 Performance | [Fixed-path measurements, bounded errors and advisory budgets](../../ecosystem/packages/performance/src/measure.mjs#L4) | 3 | Exact match | — |
| P44 Accessibility | [Contrast limits, native input labels and heading inspection](../../ecosystem/packages/accessibility/src/index.mjs#L12) | 4 | Exact match | — |
| P45 Privacy Manager | [Consent revision, scoped export and authorized deletion](../../ecosystem/packages/privacy-manager/src/privacy.mjs#L18) | 4 | Exact match | — |
| P46 Activity Log | [Permission-scoped activity filtering and cursor bounds](../../ecosystem/packages/activity-log/src/audit.mjs#L10) | 1 | Exact match | — |
| P47 Automation | [Signed action provenance, bound review, retries and replay](../../ecosystem/packages/automation/src/service.mjs#L5) | 3 | Exact match | — |
| P48 AI Editorial Assistant | [Explicit admission, evidence-bound proposal and concise projection](../../ecosystem/packages/ai-editorial-assistant/src/proposals.mjs#L8) | 2 | Exact match | — |
| P49 Publishing House | [Revision-pinned verifier, subprocess and handoff integrity](../../ecosystem/packages/publishing-house/src/factory.mjs#L25) | 2 | Exact match | — |
| P50 Agent Control Center | [Scoped artifact selection, bounded file reads and projected receipts](../../ecosystem/packages/agent-control-center/src/evidence.mjs#L13) | 4 | Exact match | — |
