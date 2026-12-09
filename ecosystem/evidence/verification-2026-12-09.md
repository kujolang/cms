# CMS expansion release verification · December 9, 2026

The [mission inventory](../mission.json) records 30 new themes, 50 new plugins,
10 blueprints and nine foundation missions. It identifies every package by
source path, version, detached SHA-256 receipt, checks, independent review and
remaining blockers. The inventory and [certification gate](../scripts/certify.mjs)
distinguish a verified archive, working fixture and release approval.

The [catalog](../catalog/catalog.json) preserves Field Notes and Contact Form.
The strict candidate gate passed all 99 missions and verified all 90
expansion archives. The private catalog includes 30 themes, 50 plugins and
10 blueprints alongside the two existing package identities.
Use the [walkthrough](../README.md) for a clean CMS, Studio, theme and plugin.
The [capability matrix](../specs/capability-matrix.md) links the original
[baseline](baseline.md), [architecture decisions](../specs/architecture.md)
and Kujo Spec criteria for all 99 missions.

## Repositories and platform checks

| Scope | Verification |
| --- | --- |
| [CMS](https://github.com/kujolang/cms/tree/codex/cms-extension-ecosystem) | CMS SQLite schema 13 and Kujo 1.10.0 passed the release gate, including 40 contracts, authorization, native integrations, startup and restart, migrations, jobs, backup and restore, and performance budgets. Verified plugin replacement preserves installation identity and activation, validates candidate readiness and settings, and retains exact terminal and Studio rollback. |
| [Studio](https://github.com/kujolang/cms-example/tree/codex/cms-expansion-studio) | Node 26.13.1 passed the check suite, including 45 tests, lint, type checking, production build and dependency audit. Genuine Chromium verified a saved setting and blueprint preview, publication consent and content conflict. Studio also supports guarded plugin replacement, rollback, an Activity Log workspace with scoped exports, and a Translation Status workspace for authorized editors. |
| [Linux theme deployment](https://github.com/kujolang/cms/actions/runs/48383935037) | All 30 exact archives booted in isolated Docker runtimes. Twenty-nine candidates previewed real published content, promoted through the gateway, excluded drafts and rolled back to the pinned Journal baseline with unchanged CMS content. A rootless Podman Workcell independently passed four network, identity and engine tests. [Exact archive and Workcell receipts](theme-deployment-2026-12-09.json). |
| [Field Notes](https://github.com/kujolang/cms-field-notes-theme/tree/codex/cms-field-notes-1.0.4) | The 1.0.3 package installs, but two critical locked-dependency advisories block its archive link. The [1.0.4 candidate](cms-field-notes-theme-1.0.4.json) passed the dependency audit, pinned intake, production build and local Cloudflare Worker delivery with anonymous draft exclusion. [GitHub advisory](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3). |
| [Contact Form](https://github.com/kujolang/cms-contact-form/tree/codex/cms-contact-form-package-checks) | The [published 1.0.1 ZIP](cms-contact-form.json) passed exact intake, public widget and submission, operator listing and anonymous admin denial. Its health endpoint reports 1.0.0. The packaging repair branch obtains health version from package metadata, includes the verification script and passes all 11 tests from source and the rebuilt archive. |

Theme verification includes 90 Chromium captures at phone, tablet and desktop
sizes, plus CMS-backed rendering and discovery. [Browser checks and exact package pins](theme-browser-2026-12-09.json). Accessibility evidence covers keyboard and fixture
behavior and automated checks, with assistive-technology assessment still
package-specific. The Performance connector reports per-route measurements and
cache behavior, supports authorized invalidation through the operator's cache
adapter, and retains other route results after a transport failure.

The 30-query local CMS baseline recorded p95 latency of 131 ms for health,
155 ms for entry listing and 127 ms for sitemap generation. A later 30-query
run measured 29 ms, 25 ms and 24 ms in that order. Both runs used disposable
loopback fixtures. Host load varied, which limits comparisons between runs.
Reproduce with `CMS_PERF_RUNS=30 bash scripts/perf-baseline.sh` and check
`bash scripts/perf-budget-check.sh`. Detached receipts report exact ZIP sizes.
Theme ZIPs range from 90,962 to 724,266 bytes, plugins from 7,035 to 31,429,
and blueprints from 28,179 to 49,452.

## Composed sites

| Blueprint | Verified behavior and limits |
| --- | --- |
| B01 Online Magazine | Issue and article delivery, replay, managed media, SEO and schema, same-origin indexed article search with archive fallback, and newsletter consent. |
| B02 Clothing Store | Variant bag and exact checkout pricing, coupon, shipping and tax, signed sandbox fixture payment, stock and order receipts. Production account ingress and provider qualification remain open. |
| B03 Paid Membership Community | Same-origin join, signed recurring settlement, private profiles and discussions, cancellation, access expiry and safe re-enrollment. The fixture uses operator-issued CMS sessions. |
| B04 Online Course Platform | Sandbox enrollment, private lessons, required quizzes, progress and owner-only certificates. An optional workbook uses its own verified purchase, buyer-only delivery and full-refund revocation. |
| B05 Independent Musician | Releases, concerts, same-origin digital checkout, buyer order history, private receipt and download navigation, and verified full-refund revocation. |
| B06 Home Services | Tradesman delivery, signed quote notifications and consent-scoped lead and CRM creation, protected booking cancellation, and moderated testimonials. |
| B07 Software Company | Launchpad delivery, guarded demo form, attribution, reporting, SEO and template creation. CMS fetches are bounded on both tested runtimes. |
| B08 Real Estate Agency | Estate delivery, typed filters, routed form, metadata-only notification and authorized consent projection into Lead Manager and CRM. |
| B09 Nonprofit | Cause delivery, same-origin one-time and fixed monthly sandbox checkout, invoice-deduplicated progress, private donation history and receipts, published events, newsletter consent, and versioned privacy policy. |
| B10 Agent-operated Publication | Retained Factory verification, private intake, editorial role separation, provider-consented proposal, guarded scheduling and protected revision provenance. A separate fictional bulletin covers approved immediate publication. |

The local composition and deployment suite passed 114 checks with Chromium and
the retained Factory fixtures enabled. Later exact-archive reruns covered the
Client Portal, Learning Management quiz changes, Affiliate Manager refund
reporting, B10 scheduling and Agent Control Center deactivation. Strict Kujo
Spec verification passed all nine files. All eight starter profiles and atomic
typed field rename with reverse recovery were exercised.

| Integration | Native verification |
| --- | --- |
| Localization and SEO Toolkit | Canonical localized paths, hreflang, published fallback, withdrawal and draft exclusion, operator-only translation review status, and menu and sitemap coverage. |
| Forms Builder and Newsletter | Exact archived builder UI, scoped consent projection, signed double opt-in, unsubscribe-safe replay, and verified Resend delivery and bounce receipts. |
| Events and Payments | Signed sandbox settlement and refund, late payment review, withdrawal and deactivation, and capacity-preserving concurrent settlement. |
| Donations and Payments | Verified test checkout binding, exact monthly terms, one settled invoice per cycle, outage replay, and private receipts. [Stripe invoice payment contract](https://docs.stripe.com/api/invoice-payment/object). |
| Social Publisher | Independent Mastodon and Bluesky protocol fixtures, destination-bound approval, deactivation and verified delivery or reconciliation. |
| Commerce, Shipping and Taxes | Fulfillment follows the paid physical order and recorded method. The optional sandbox Stripe Tax adapter verifies currency and exact amounts for configured Canadian provinces and stores a calculation receipt. [Stripe Tax calculation contract](https://docs.stripe.com/api/tax/calculations/create). |
| Affiliates and Commerce | An operator can reconcile an immutable conversion against verified refunds. Payout review distinguishes unchecked, unrefunded, partial and reversed commission snapshots. |
| Editorial Workflow, Automation and Agent Control Center | Native approvals bind the reviewed content and terms. Automation pauses on deactivation, and Agent Control Center exposes scoped approvals and protected Dispatch and RunLedger evidence. |

Each blueprint includes source, a validated manifest, fixture media and a
reproducible ZIP. B10 uses the retained Publishing House run
`20261113-065550-16f495f8` from Factory commit `639b6c31f5d3eb171246f324a82d96fbe5c960ff`.
The canonical pack hash is
`c5859546f37719a02ac2c90d131fa3eaeabc465223d190f8523303a94c394250`.
The CMS connector pins the verifier to the approved Git object and binds a run
to one draft even across renames, operator changes and restarts. The preserved
pack and offline Kujo Dispatch and RunLedger receipts do not require a fresh
provider spend. Software Factory passed its [upstream standalone workflow at the reviewed source](https://github.com/kujolang/software-factory/actions/runs/46285575846). In the local environment, 425 of 448 tests passed, 21 failed and two skipped. The local failures occurred during disk-space admission and follow-on missing artifacts.

## Reproduce verification

Use a disposable CMS with its documented Kujo runtime and installed dependencies.
The GitHub compatibility workflow runs with Linux, Node 26.13.1 and Kujo 1.2.2.
Local integrated verification uses Kujo 1.10.0. Set
`CMS_PAGE_BUILDER_CHROMIUM` to a local Chromium executable and
`CMS_PUBLISHING_FACTORY_FIXTURE` to an approved checkout holding the retained
Factory pack to include the local browser and Factory cases. Install Python
Playwright 1.49.0 and set `POPUP_RUN_BROWSER=1`, `PORTAL_RUN_BROWSER=1` and
`PORTAL_CHROMIUM` to include both installed browser workspaces.

```sh
for manifest in ecosystem/packages/*/package.json; do
  package="${manifest%/package.json}"
  if [ -f "$package/package-lock.json" ]; then
    npm --prefix "$package" ci --ignore-scripts || exit
  fi
  npm --prefix "$package" test && npm --prefix "$package" run package || exit
done
python3 ecosystem/blueprints/package.py
node --test --test-concurrency=1 ecosystem/deployment/*.test.mjs \
  ecosystem/blueprints/installer.test.mjs ecosystem/scripts/*.test.mjs
node --test ecosystem/scripts/verify-native-packages.mjs
node ecosystem/scripts/prepare-local-catalog.mjs ecosystem/packages/*/catalog-entry.json --blueprints
node ecosystem/scripts/certify.mjs --artifact-check --summary
node ecosystem/scripts/certify.mjs --summary
```

The release gate validates the dependency graph and the hosted qualification
receipt against every current theme pin. The [inventory](../mission.json)
links package-specific evidence. Certification covers the reproducible
candidate and documented test-mode behavior. Payments and recurring billing
accept Stripe test mode. Live financial flows, provider accounts, public
deployment, release asset publication and Field Notes 1.0.4 publication require
separate authorization. Privacy Manager certifies its owned export, retention
and deletion workflows. Cross-plugin requests need independently verified
subject ownership before another service can disclose or erase records.
