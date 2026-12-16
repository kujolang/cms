# Studio plugin catalog and workflow checks · 2026-12-16

This supersedes the Plugins page description in [the defaults review](2026-12-16-studio-defaults.md). Studio 89d4215 uses CMS de103c4. These are branch checks. No production release or site migration occurred.

## What a new site sees

The Plugins page no longer lists built-in tools or offers their standalone editions. The expansion inventory contains 50 plugins. The Studio browser accepts 38 of those keys before applying search and category filters. The configured catalog can return fewer or additional packages. Existing standalone installations retain management controls so operators can disable or roll them back.

The twelve omitted listings are Content Blocks, Page Builder, Custom Fields, Content Models, Content Templates, Media Manager, Redirect Manager, SEO Toolkit, Schema Builder, Search, Accessibility and Activity Log. Studio covers the common tasks. It does not run every standalone service. Social Publisher handles outbound publishing, which is separate from visitor sharing. Analytics, forms and privacy services remain optional.

## Changes beyond the catalog

- Content admins can preview how many entries a top-level field rename affects and apply the reviewed plan. Editing content invalidates a stale plan. Reversing a rename requires a fresh preview. The operation is limited to 500 entries and 4 MiB.
- Draft and revision checks link to the affected preview element, display measured contrast when available and clear stale findings on content changes. The controls focus the preview. They do not modify content.
- Bookings supports visitor time zones and separate move and cancellation receipts. Moves preserve the service and staff member. The home services blueprint routes the move request.
- Campaign Manager checks Studio article and page paths and retains approved public query parameters without replacing campaign attribution.
- Content Importer reconciles interrupted writes against draft receipts. Replaying an import preserves manual changes. Receipts are part of draft metadata and do not constitute an immutable history.
- Memberships explains current access and grant expiry to authorized operators without returning the protected resource.
- Free events give waiting accounts first claim in queue order for up to 24 hours from joining, capped at event start. Attendees check status for schedule changes and must claim an available seat. Paid and external tickets remain separate.

## Evidence

[Studio integration](https://github.com/kujolang/cms-example/actions/runs/49833990640) passed with eight existing navigation warnings and zero dependency audit findings. The native field test covers a rejected cross-origin request, changed data, a successful rename and restoration.

Local component checks in Chromium, Firefox and WebKit loaded the 50 mission keys with fixture metadata, showed 38 cards, excluded a default-only category and found Social Publisher but neither Page Builder nor SEO Toolkit. Keyboard checks at 375 and 1440 CSS pixels focused a skipped heading, restored its original tab behavior on blur and cleared the finding after a correction. These checks used desktop browser engines.

Local acceptance included the home services gateway, live draft import, membership and event packages, and six Analytics and publishing fixture tests with zero skips. Certification counted 99 entries and 90 candidate artifacts, with none pending or invalid.

The [portfolio review](2026-12-16-cms-extension-portfolio-review.md) tracks wider product work. Real payment reconciliation, outbound delivery evidence, external data erasure, cross-interface permission coverage, per-theme journeys and physical device and screen-reader checks remain outside this evidence.

[CMS expansion acceptance](https://github.com/kujolang/cms/actions/runs/49832867553) passed the core gate, 377 tests against all 50 packaged plugins, 296 combined checks and 30 native checks. The two fixture-dependent skips passed in the local run above.
