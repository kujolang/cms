# Kujo CMS extension portfolio review · 16 December 2026

**Recommendation** — Keep the example useful on its own. Make the catalog smaller from the user's perspective by grouping related tools and showing only relevant integrations. Preserve the independent packages and 1.0.0 versions while validating those choices. These are recommendations, not an approved migration.

## Decisions in priority order

1. **Fix silent omissions before promoting Academy.** In the [published course view](../../ecosystem/packages/academy-theme/app/theme.mjs#L61), the course filter runs after [recent](../../ecosystem/packages/_theme-kit/cms.mjs#L119) selects the newest 200 lessons across the site. I ran the extracted Academy ZIP with synthetic public delivery responses, one matching published lesson, and all other lessons belonging to another course. Position 200 produced the lesson link. Position 201 produced “Lessons will appear here when published.” The record still exists. Query by relationship before paging, then test course lists, sibling links and instructor pages at 199, 200 and 201. All 29 shared-kit themes call recent somewhere. Dispatch and Estate disclose their window on specific lists. Audit each join separately before generalizing the defect.
2. **Make the default publication reliable.** Native CMS owns identity, authorization, revisions, validation, audit events and publication state. The example owns the everyday editor, media picker, taxonomy, scheduling, SEO edits, share links, account attribution and basic search. Preserve the [existing SEO workspace](https://github.com/kujolang/cms-example/blob/1c43b0a/app/cms/SeoWorkspace.tsx). Surface the [SEO audit](../../ecosystem/packages/seo-toolkit/README.md) there. Social Publisher sends approved posts to external accounts, a different permission and failure model from a visitor sharing an article.
3. **Close the preview-to-publication gap.** [Page Builder](../../ecosystem/packages/page-builder/README.md) requires a private service, session and entry ID. [Blocks](../../ecosystem/packages/content-blocks/README.md) requires an explicit adapter. I found no direct renderDocument or meta.blocks wiring in the reviewed theme app/server sources, shared kit or expansion Studio app/lib. That is an integration risk. Run one styled nested draft through save, publish, theme switch and restore. Require visible fallback and editor warning for unsupported blocks. Never silently discard content.
4. **Make activation truthful.** Of 50 plugin manifests, 41 expose only service_url and nine expose no settings properties. These counts exclude connector settings and custom dashboards. Only 27 declare at least one manifest Ability. The [main example](https://github.com/kujolang/cms-example/blob/1c43b0a/app/cms/ExtensionsWorkspace.tsx) handles upload and status. The [expansion branch](https://github.com/kujolang/cms-example/blob/92aaf47/app/cms/ExtensionsWorkspace.tsx) adds revision-checked settings and has Forms and Analytics workspaces. Reconcile branches first. For each install show dependencies, hosting requirements, effective nonsecret settings, connection test, last success, permissions, data location and disable/export behavior. Give editors a meaningful first task. Retain server-only secrets and avoid a generic raw JSON editor.
5. **Draw clear production boundaries.** Payments and Subscriptions are test-mode connectors. Donations is sandbox fundraising. Label dependent storefronts and blueprints too. [Commerce](../../ecosystem/packages/commerce/README.md) leaves shipping addresses to another workflow and counts redeemed coupons on expired holds. Resolve those policies explicitly. [Privacy Manager](../../ecosystem/packages/privacy-manager/README.md) erases local consent history only. [Backup](../../ecosystem/packages/backup-restore/README.md) snapshots the CMS database only. Show partial completion until every participating store has a receipt.
6. **Test permissions across products.** For each connector inventory the actual principals, data and external destinations. Run anonymous, owner, unrelated account, suspended user and least-privileged operator cases through supported UI, API, CLI and MCP routes. Require the same field redaction and scope, revocation before the next read, no secret-bearing logs and explicit approval for sensitive writes. Verify dedicated per-site stores, isolation across two sites, credential rotation and export access. Check package origin and deployed service identity separately from archive digests. These are proposed gates, not findings of unauthorized access.
7. **Measure before tuning.** [Search](../../ecosystem/packages/search/src/index.mjs#L218) can recheck up to 25 candidates in groups of five. Keep published-state checks and add a bounded batch read. [Shared navigation](../../ecosystem/packages/_theme-kit/cms.mjs#L85) plus settings can cost four requests before page data. Measure request count, bytes, memory, database time, p50 and p95 on cold and warm routes with 20, 201 and 10,000 records. Compare bare CMS, installed but inactive, and representative active stacks. Cache public menus by site, locale and revision only after proving invalidation. Avoid loading entire catalogs to fix pagination.
8. **Judge by completed tasks.** Start with Journal, Foundation and Supply as editorial, business and store reference sites. For each theme test blank content, long titles, slow images, 320px screens, zoom, focus order, keyboard-only completion and a second language. All 30 have an English HTML language literal in app source. Derive language and direction from the site and localize interface text. Require a novice to publish, recover an edit and switch themes without a token or terminal. Before folding packages together preserve keys, map settings, provide a dry run and verify rollback.

## Plugin decisions

The last column proposes work and its rationale. Package links point to the implementation. The two numeric columns count manifest settings properties and declared Abilities only. A zero does not rule out a separate API, CLI or standalone workspace.

| ID | Plugin | Placement | Settings | Abilities | What I would change and why |
|---|---|---|---:|---:|---|
| P01 | [Content Blocks](../../ecosystem/packages/content-blocks/) | B | 0 | 0 | u |
| P02 | [Page Builder](../../ecosystem/packages/page-builder/) | O | 1 | 0 | p |
| P03 | [Custom Fields](../../ecosystem/packages/custom-fields/) | S | 1 | 1 | t |
| P04 | [Content Models](../../ecosystem/packages/content-models/) | C | 1 | 0 | o |
| P05 | [Editorial Workflow](../../ecosystem/packages/editorial-workflow/) | O | 1 | 1 | p |
| P06 | [Content Templates](../../ecosystem/packages/content-templates/) | S | 1 | 1 | t |
| P07 | [Media Manager](../../ecosystem/packages/media-manager/) | S | 1 | 1 | t |
| P08 | [Redirect Manager](../../ecosystem/packages/redirect-manager/) | S | 1 | 4 | p |
| P09 | [Localization](../../ecosystem/packages/localization/) | O | 1 | 1 | p |
| P10 | [Content Importer](../../ecosystem/packages/content-importer/) | O | 1 | 0 | p |
| P11 | [SEO Toolkit](../../ecosystem/packages/seo-toolkit/) | S | 0 | 0 | E |
| P12 | [Schema Builder](../../ecosystem/packages/schema-builder/) | S | 0 | 0 | h |
| P13 | [Analytics](../../ecosystem/packages/analytics/) | O | 1 | 2 | p |
| P14 | [Newsletter](../../ecosystem/packages/newsletter/) | O | 1 | 1 | p |
| P15 | [Forms Builder](../../ecosystem/packages/forms-builder/) | O | 1 | 2 | p |
| P16 | [Popup Builder](../../ecosystem/packages/popup-builder/) | C | 0 | 0 | a |
| P17 | [Social Publisher](../../ecosystem/packages/social-publisher/) | O | 1 | 1 | p |
| P18 | [Search](../../ecosystem/packages/search/) | O | 1 | 3 | p |
| P19 | [Campaign Manager](../../ecosystem/packages/campaign-manager/) | C | 0 | 0 | a |
| P20 | [Reviews & Testimonials](../../ecosystem/packages/reviews-testimonials/) | O | 1 | 1 | p |
| P21 | [Commerce](../../ecosystem/packages/commerce/) | O | 1 | 0 | p |
| P22 | [Payments](../../ecosystem/packages/payments/) | S | 1 | 1 | a |
| P23 | [Memberships](../../ecosystem/packages/memberships/) | O | 1 | 1 | p |
| P24 | [Subscriptions](../../ecosystem/packages/subscriptions/) | S | 1 | 1 | a |
| P25 | [Digital Downloads](../../ecosystem/packages/digital-downloads/) | C | 1 | 0 | o |
| P26 | [Discounts & Coupons](../../ecosystem/packages/discounts-coupons/) | C | 1 | 1 | o |
| P27 | [Shipping](../../ecosystem/packages/shipping/) | C | 1 | 0 | o |
| P28 | [Taxes](../../ecosystem/packages/taxes/) | C | 1 | 0 | o |
| P29 | [Donations](../../ecosystem/packages/donations/) | S | 1 | 1 | a |
| P30 | [Affiliate Manager](../../ecosystem/packages/affiliate-manager/) | C | 1 | 0 | o |
| P31 | [Bookings](../../ecosystem/packages/bookings/) | O | 1 | 1 | p |
| P32 | [Events](../../ecosystem/packages/events/) | O | 1 | 1 | p |
| P33 | [Directories](../../ecosystem/packages/directories/) | O | 0 | 0 | p |
| P34 | [CRM](../../ecosystem/packages/crm/) | O | 1 | 1 | p |
| P35 | [Lead Manager](../../ecosystem/packages/lead-manager/) | C | 1 | 1 | o |
| P36 | [Learning Management](../../ecosystem/packages/learning-management/) | O | 1 | 1 | p |
| P37 | [Community](../../ecosystem/packages/community/) | O | 1 | 1 | p |
| P38 | [Comments](../../ecosystem/packages/comments/) | O | 1 | 0 | p |
| P39 | [Job Board](../../ecosystem/packages/job-board/) | O | 1 | 1 | p |
| P40 | [Client Portal](../../ecosystem/packages/client-portal/) | O | 0 | 0 | p |
| P41 | [Backup & Restore](../../ecosystem/packages/backup-restore/) | O | 0 | 0 | p |
| P42 | [Security Center](../../ecosystem/packages/security-center/) | O | 1 | 0 | p |
| P43 | [Performance](../../ecosystem/packages/performance/) | O | 1 | 0 | p |
| P44 | [Accessibility](../../ecosystem/packages/accessibility/) | E | 0 | 0 | d |
| P45 | [Privacy Manager](../../ecosystem/packages/privacy-manager/) | S | 1 | 1 | p |
| P46 | [Activity Log](../../ecosystem/packages/activity-log/) | S | 1 | 0 | t |
| P47 | [Automation](../../ecosystem/packages/automation/) | O | 1 | 1 | p |
| P48 | [AI Editorial Assistant](../../ecosystem/packages/ai-editorial-assistant/) | O | 1 | 0 | p |
| P49 | [Publishing House](../../ecosystem/packages/publishing-house/) | I | 1 | 0 | n |
| P50 | [Agent Control Center](../../ecosystem/packages/agent-control-center/) | I | 1 | 1 | n |

## Theme decisions

Keep distinct content models and user journeys. Share rendering, accessibility and setup controls across related designs. Offer a live preview with real site data and flag missing dependencies before activation.

| ID | Theme | Use | Settings | First acceptance test or improvement |
|---|---|---|---:|---|
| T01 | [Dispatch](../../ecosystem/packages/dispatch-theme/) | N | 4 | e |
| T02 | [Editorial](../../ecosystem/packages/editorial-theme/) | M | 5 | a |
| T03 | [Journal](../../ecosystem/packages/journal-theme/) | D | 3 | e |
| T04 | [Byline](../../ecosystem/packages/byline-theme/) | A | 4 | u |
| T05 | [Signal](../../ecosystem/packages/signal-theme/) | N | 5 | e |
| T06 | [Frequency](../../ecosystem/packages/frequency-theme/) | A | 3 | u |
| T07 | [Archive](../../ecosystem/packages/archive-theme/) | P | 3 | h |
| T08 | [Index](../../ecosystem/packages/index-theme/) | D | 4 | o |
| T09 | [Foundation](../../ecosystem/packages/foundation-theme/) | B | 4 | u |
| T10 | [Tradesman](../../ecosystem/packages/tradesman-theme/) | T | 6 | r |
| T11 | [Counsel](../../ecosystem/packages/counsel-theme/) | L | 5 | e |
| T12 | [Practice](../../ecosystem/packages/practice-theme/) | H | 4 | e |
| T13 | [Ledger](../../ecosystem/packages/ledger-theme/) | A | 4 | d |
| T14 | [Agency](../../ecosystem/packages/agency-theme/) | A | 4 | g |
| T15 | [Blueprint](../../ecosystem/packages/blueprint-theme/) | A | 4 | r |
| T16 | [Estate](../../ecosystem/packages/estate-theme/) | R | 6 | e |
| T17 | [Supply](../../ecosystem/packages/supply-theme/) | S | 5 | t |
| T18 | [Thread](../../ecosystem/packages/thread-theme/) | F | 6 | a |
| T19 | [Merchant](../../ecosystem/packages/merchant-theme/) | M | 5 | a |
| T20 | [Digital Goods](../../ecosystem/packages/digital-goods-theme/) | D | 6 | o |
| T21 | [Table](../../ecosystem/packages/table-theme/) | R | 5 | e |
| T22 | [Market](../../ecosystem/packages/market-theme/) | M | 4 | a |
| T23 | [Backstage](../../ecosystem/packages/backstage-theme/) | M | 5 | u |
| T24 | [Venue](../../ecosystem/packages/venue-theme/) | E | 4 | v |
| T25 | [Collective](../../ecosystem/packages/collective-theme/) | M | 6 | e |
| T26 | [Academy](../../ecosystem/packages/academy-theme/) | L | 5 | e |
| T27 | [Cause](../../ecosystem/packages/cause-theme/) | N | 6 | o |
| T28 | [Athletic](../../ecosystem/packages/athletic-theme/) | F | 5 | i |
| T29 | [Launchpad](../../ecosystem/packages/launchpad-theme/) | S | 5 | o |
| T30 | [Studio](../../ecosystem/packages/studio-theme/) | P | 4 | o |

## Evidence and limits

Reviewed [mission inventory](../../ecosystem/mission.json), manifests, package descriptions, source and test surfaces, with targeted implementation checks on the workflows above. Baselines were CMS a1409f1, cms-example origin/main 1c43b0a and expansion Studio 92aaf47. The example branches differ. No runtime or version changes were made.

- `node ecosystem/scripts/certify.mjs --summary` reported 99 certified missions, 90 candidate artifacts and zero invalid artifacts.
- `node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 367 tests across all 50 exact ZIPs.
- `node --test --test-concurrency=1 ecosystem/scripts/verify-theme-*.test.mjs` passed 59 tests with zero skips, including site, detail binding and structured data checks.
- The additional Academy boundary check used the shipped renderer with a simulated CMS response. It is outside the passing suites.

This is a portfolio and source review with targeted execution. It does not establish live provider readiness, load capacity, complete security assurance, user-study results or visual accessibility across all devices. No production data or live payments were used.
