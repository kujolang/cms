# CMS Expansion plugin hardening fixes

The 50 new plugins were reviewed in fix mode on `codex/cms-extension-ecosystem`, starting from `accbedd1f6cf2ea4998e3f6dc3a6634448c6d495` in a clean worktree. The [prior package audit](cms-expansion-package-hardening.md) records implementation and checklist phases 0–16 for each package. This report records the subsequent fixes, compatibility choices and verification. Core CMS remains the authority for identities, published search eligibility and native snapshots. Themes, blueprints and production providers are integration boundaries for this pass.

## Fixed findings

| Finding | Priority and evidence | Change and verification |
| --- | --- | --- |
| H02 Backup & Restore | P1, source-supported integrity issue. The native restore produced a staged file after the original approval check. | Recovery computes the staged file's SHA-256 before linking it to the destination. The native CLI test checks the published file's exact digest and the existing no-overwrite contract. |
| H03 Analytics | P1, reproduced. With a one-day policy, an expired SQLite row survived two idle days and was pruned on the next authorized report. | Added an hourly idle sweep alongside startup and request-time pruning. The sweep clears on server shutdown and reports a failed cycle without logging stored data. A deterministic clock-based test inspects the actual database and checks that current rows survive. |
| H07 Plugin HTTP helpers | P2, confirmed drift. Twenty-nine standalone helpers fell into two byte-identical groups. A Web `Headers` object or tuple list lost its header fields when spread into an object. A successful response with an absent body attempted to iterate it. | Normalize all header forms, preserve the JSON accept policy and return an explicit null body for bodyless success. The 31 embedded copies now have one byte-identical contract enforced in the composition suite. Analytics and Campaign Manager CLI reads now use that contract with 512 KiB and 4 MiB response limits, preserving their deadlines. |
| H08 Search | P2, measured. Returning one result from two healthy ranked candidates read both records. | The plugin verifies only as many records as the page still needs, then restores wider parallel batches after a stale hit. The exact fixture reads one record in the healthy case and still finds a live replacement for a stale hit. The native publication check and ranked candidate ceiling remain in force. |
| Plugin archive admission | P1, source-supported release-integrity gap. A digest match only tied the certificate to bytes, without comparing the manifest identity and content metadata in the detached receipt. | Certify now uses the existing ZIP inspector on the same hashed bytes for all 50 plugins. It checks the manifest's schema, key and version, plus file count and expanded size. Theme and blueprint receipt rules retain their existing behavior. Changes to the inspector trigger extension acceptance CI. |
| Commerce input failures | P2, source-supported and regression-tested. The UTF-8 decoder could turn malformed input into a service error, and a request stream could be destroyed before its bounded-input response was sent. | Input errors return the existing `400` JSON shape. Over-limit requests send the error before closing the connection. The fixture verifies a corrected valid checkout after an encoding error. |
| Popup Builder and Client Portal | P2, source-supported resource handling. Failed upstream reads could leave the response body open. | Discard unusable upstream bodies before returning bounded failure responses. Popup Builder's fixture confirms cancellation. Client Portal's existing native and browser coverage checks user-visible behavior. |

## Verification and measurements

- Baseline was 160 passing plugin unit cases at the same source revision. The updated package matrix rebuilt all 50 plugin ZIPs and passed **163 unit cases** on Node 26.13.1. The HTTP parity and transport regression suite adds two passing checks.
- The strict and artifact gates both certified all 99 missions with 90 valid artifacts. The 35 modified packages have updated detached receipts, and the 15 other plugin archives reproduced their existing receipts.
- The one-result Search fixture dropped from two upstream record reads to one. It preserves the selected record and performs two reads when the first record is stale. This comparison counts calls on the same local fixture. It makes no production latency or memory claim.
- Across all 50 plugin ZIPs, compressed bytes changed from 911,690 to 914,899, an increase of 3,209 bytes including the new regression tests, HTTP code and two bundled standalone helpers. External dependencies and model schemas are unchanged. Model token cost was unmeasured.
- Existing public APIs, CLI invocations, configuration environment variables, persistence layouts and package versions are preserved. The affected failure envelopes, verification checks and retention timing have the deliberate changes described above. The refreshed archives are review candidates.

Representative local commands, run from the CMS root:

```sh
jq -r '.missions[] | select(.kind=="plugin") | .release.directory | sub("/dist$";"")' ecosystem/mission.json |
while IFS= read -r directory; do
  npm --prefix "ecosystem/$directory" run package || exit
  npm --prefix "ecosystem/$directory" test || exit
done
node --test ecosystem/scripts/verify-plugin-http.test.mjs
node ecosystem/scripts/package-release.mjs verify ecosystem/packages/analytics/dist/analytics-1.0.0.zip ecosystem/evidence/analytics.json
node ecosystem/scripts/certify.mjs --artifact-check --summary
node ecosystem/scripts/certify.mjs --summary
```

The original H01 and H04–H06 apply to themes and remain in the prior audit. A CMS batch route for Search is a separate architecture decision and would need production-shaped measurements. The limited local Search improvement keeps the existing authority boundary. Live-provider behavior and production release operations remain outside candidate verification.

## Plugin coverage

Every listed plugin passed its package suite, rebuild and archive verification. The table identifies which packages also had a source change.

| Plugin | Scoped change |
| --- | --- |
| P01 [Content Blocks](../../ecosystem/packages/content-blocks/README.md) | Release verification strengthened |
| P02 [Page Builder](../../ecosystem/packages/page-builder/README.md) | HTTP transport contract |
| P03 [Custom Fields](../../ecosystem/packages/custom-fields/README.md) | HTTP transport contract |
| P04 [Content Models](../../ecosystem/packages/content-models/README.md) | HTTP transport contract |
| P05 [Editorial Workflow](../../ecosystem/packages/editorial-workflow/README.md) | HTTP transport contract |
| P06 [Content Templates](../../ecosystem/packages/content-templates/README.md) | HTTP transport contract |
| P07 [Media Manager](../../ecosystem/packages/media-manager/README.md) | HTTP transport contract |
| P08 [Redirect Manager](../../ecosystem/packages/redirect-manager/README.md) | Release verification strengthened |
| P09 [Localization](../../ecosystem/packages/localization/README.md) | HTTP transport contract |
| P10 [Content Importer](../../ecosystem/packages/content-importer/README.md) | HTTP transport contract |
| P11 [SEO Toolkit](../../ecosystem/packages/seo-toolkit/README.md) | Release verification strengthened |
| P12 [Schema Builder](../../ecosystem/packages/schema-builder/README.md) | Release verification strengthened |
| P13 [Analytics](../../ecosystem/packages/analytics/README.md) | Idle retention and bounded CLI reporting |
| P14 [Newsletter](../../ecosystem/packages/newsletter/README.md) | HTTP transport contract |
| P15 [Forms Builder](../../ecosystem/packages/forms-builder/README.md) | Release verification strengthened |
| P16 [Popup Builder](../../ecosystem/packages/popup-builder/README.md) | Failed catalog body cleanup |
| P17 [Social Publisher](../../ecosystem/packages/social-publisher/README.md) | Release verification strengthened |
| P18 [Search](../../ecosystem/packages/search/README.md) | HTTP handling and fewer eligibility reads |
| P19 [Campaign Manager](../../ecosystem/packages/campaign-manager/README.md) | Bounded CMS CLI reads |
| P20 [Reviews & Testimonials](../../ecosystem/packages/reviews-testimonials/README.md) | Release verification strengthened |
| P21 [Commerce](../../ecosystem/packages/commerce/README.md) | Bounded request parsing and UTF-8 input errors |
| P22 [Payments](../../ecosystem/packages/payments/README.md) | Release verification strengthened |
| P23 [Memberships](../../ecosystem/packages/memberships/README.md) | HTTP transport contract |
| P24 [Subscriptions](../../ecosystem/packages/subscriptions/README.md) | Release verification strengthened |
| P25 [Digital Downloads](../../ecosystem/packages/digital-downloads/README.md) | Release verification strengthened |
| P26 [Discounts & Coupons](../../ecosystem/packages/discounts-coupons/README.md) | HTTP transport contract |
| P27 [Shipping](../../ecosystem/packages/shipping/README.md) | HTTP transport contract |
| P28 [Taxes](../../ecosystem/packages/taxes/README.md) | HTTP transport contract |
| P29 [Donations](../../ecosystem/packages/donations/README.md) | Release verification strengthened |
| P30 [Affiliate Manager](../../ecosystem/packages/affiliate-manager/README.md) | HTTP transport contract |
| P31 [Bookings](../../ecosystem/packages/bookings/README.md) | HTTP transport contract |
| P32 [Events](../../ecosystem/packages/events/README.md) | HTTP transport contract |
| P33 [Directories](../../ecosystem/packages/directories/README.md) | Release verification strengthened |
| P34 [CRM](../../ecosystem/packages/crm/README.md) | HTTP transport contract |
| P35 [Lead Manager](../../ecosystem/packages/lead-manager/README.md) | HTTP transport contract |
| P36 [Learning Management](../../ecosystem/packages/learning-management/README.md) | HTTP transport contract |
| P37 [Community](../../ecosystem/packages/community/README.md) | HTTP transport contract |
| P38 [Comments](../../ecosystem/packages/comments/README.md) | HTTP transport contract |
| P39 [Job Board](../../ecosystem/packages/job-board/README.md) | HTTP transport contract |
| P40 [Client Portal](../../ecosystem/packages/client-portal/README.md) | Failed CMS response cleanup |
| P41 [Backup & Restore](../../ecosystem/packages/backup-restore/README.md) | Staged recovery digest verification |
| P42 [Security Center](../../ecosystem/packages/security-center/README.md) | HTTP transport contract |
| P43 [Performance](../../ecosystem/packages/performance/README.md) | HTTP transport contract |
| P44 [Accessibility](../../ecosystem/packages/accessibility/README.md) | Release verification strengthened |
| P45 [Privacy Manager](../../ecosystem/packages/privacy-manager/README.md) | HTTP transport contract |
| P46 [Activity Log](../../ecosystem/packages/activity-log/README.md) | HTTP transport contract |
| P47 [Automation](../../ecosystem/packages/automation/README.md) | Release verification strengthened |
| P48 [AI Editorial Assistant](../../ecosystem/packages/ai-editorial-assistant/README.md) | HTTP transport contract |
| P49 [Publishing House](../../ecosystem/packages/publishing-house/README.md) | HTTP transport contract |
| P50 [Agent Control Center](../../ecosystem/packages/agent-control-center/README.md) | Release verification strengthened |
