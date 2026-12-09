# CMS expansion release verification · December 9, 2026

The [mission inventory](../mission.json) records 30 new themes, 50 new plugins,
10 blueprints and nine foundation missions. It identifies every package by
source path, version, detached SHA-256 receipt, checks, independent review and
remaining blockers. The inventory and [certification gate](../scripts/certify.mjs)
distinguish a verified archive, working fixture and release approval.

The [catalog](../catalog/catalog.json) preserves Field Notes and Contact Form.
The 90 expansion archives can be built and browsed in a private local catalog.
Use the [walkthrough](../README.md) for a clean CMS, Studio, theme and plugin.
The [capability matrix](../specs/capability-matrix.md) links the original
[baseline](baseline.md), [architecture decisions](../specs/architecture.md)
and Kujo Spec criteria for all 99 missions.

## Repositories and platform checks

| Scope | Verification |
| --- | --- |
| [CMS](https://github.com/kujolang/cms/tree/codex/cms-extension-ecosystem) | CMS SQLite schema 13 and Kujo 1.10.0 passed the release gate, including 40 contracts, authorization, native integrations, startup and restart, migrations, jobs, backup and restore, and performance budgets. Pinned upgrades and rollback retain installed identity, activation and settings. |
| [Studio](https://github.com/kujolang/cms-example/tree/codex/cms-expansion-studio) | Node 26.13.1 passed the check suite, including 41 tests, lint, type checking, production build and dependency audit. A genuine Chromium session saved a scalar setting through Studio into native CMS. The Studio adapter protects private catalog intake, verifies the expected archive digest displays plugin runtime health separately from activation, and protects scalar settings with native role checks and exact revisions. |
| [Linux theme deployment](https://github.com/kujolang/cms/actions/runs/48369743488) | All 30 exact archives booted in isolated Docker runtimes. Twenty-nine candidates previewed real published content, promoted through the gateway, excluded drafts and rolled back to the pinned Journal baseline with unchanged CMS content. A rootless Podman Workcell independently passed four network, identity and engine tests. [Exact archive and Workcell receipts](theme-deployment-2026-12-09.json). |
| [Field Notes](https://github.com/kujolang/cms-field-notes-theme/tree/codex/cms-field-notes-1.0.4) | The 1.0.3 package installs, but two critical locked-dependency advisories block its archive link. The [1.0.4 candidate](cms-field-notes-theme-1.0.4.json) passed the dependency audit, pinned intake, production build and local Cloudflare Worker delivery with anonymous draft exclusion. [GitHub advisory](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3). |
| [Contact Form](https://github.com/kujolang/cms-contact-form/tree/codex/cms-contact-form-package-checks) | The [published 1.0.1 ZIP](cms-contact-form.json) passed exact intake, public widget and submission, operator listing and anonymous admin denial. Its health endpoint reports 1.0.0. The packaging repair branch obtains health version from package metadata, includes the verification script and passes all 11 tests from source and the rebuilt archive. |

Theme verification includes 90 Chromium captures at phone, tablet and desktop
sizes, plus CMS-backed rendering and discovery. Individual package receipts
identify each archive. Accessibility evidence covers keyboard and fixture
behavior and automated checks, with assistive-technology assessment still
package-specific. The Performance connector reports per-route measurements and
cache behavior, supports authorized invalidation through the operator's cache
adapter, and retains other route results after a transport failure.

## Composed sites

| Blueprint | Verified behavior and limits |
| --- | --- |
| B01 Online Magazine | Issue and article delivery, replay, managed media, SEO and schema, published search and newsletter consent. |
| B02 Clothing Store | Variant bag and exact checkout pricing, coupon, shipping and tax, signed sandbox fixture payment, stock and order receipts. Production account ingress and provider qualification remain open. |
| B03 Paid Membership Community | Same-origin join, signed recurring settlement, private discussion, cancellation, session revocation and access expiry. The fixture uses operator-issued CMS sessions. |
| B04 Online Course Platform | Academy now routes learners through configured sandbox checkout, enrollment, private lessons, quiz, progress and owner-only certificates. Production identity provisioning and separate download fulfillment remain open. |
| B05 Independent Musician | Releases, concerts, same-origin digital checkout, buyer order history, private receipt and download navigation, and verified full-refund revocation. |
| B06 Home Services | Tradesman delivery, routed quote form, bookings and moderated testimonials. |
| B07 Software Company | Launchpad delivery, guarded demo form, attribution, reporting, SEO and template creation. CMS fetches are bounded on both tested runtimes. |
| B08 Real Estate Agency | Estate delivery, typed filters, routed form, metadata-only notification and authorized consent projection into Lead Manager and CRM. |
| B09 Nonprofit | Cause delivery, one-time donation configuration, signed fixture settlement and guarded receipt. Recurring donations remain open. |
| B10 Agent-operated Publication | Retained Publishing House artifact verification, draft-only intake, editorial role separation, provider-consented proposal, approval and anonymous publication in the disposable fixture. |

The local composition and deployment suite passed 44/44 with the Chromium and retained Factory fixtures enabled. Strict Kujo Spec verification passed all nine files. Follow-up checks covered all eight executable starter profiles, transactional content field migration with reverse recovery, and three named cross-package cases.

| Integration | Native verification |
| --- | --- |
| Localization and SEO Toolkit | Canonical localized paths, hreflang, published fallback, withdrawal and draft exclusion. |
| Forms Builder and Newsletter | Exact archived builder UI, scoped consent projection, signed double opt-in and unsubscribe-safe replay. |
| Events and Payments | Signed sandbox settlement and refund, late payment review, withdrawal and deactivation, and capacity-preserving concurrent settlement. |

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
Factory pack to include the local browser and Factory cases.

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
node ecosystem/scripts/prepare-local-catalog.mjs ecosystem/packages/*/catalog-entry.json --blueprints
node ecosystem/scripts/certify.mjs --artifact-check --summary
node ecosystem/scripts/certify.mjs --summary
```

The first gate requires and verifies all 90 archive records. It passed with zero invalid artifacts. The release gate certified 14 missions and reported 85 with open criteria or uncertified dependencies. It exits nonzero until the complete dependency graph passes release acceptance. The [inventory](../mission.json)
records package-specific qualifications. Remaining cross-cutting work includes
provider account qualification, operator-specific Studio workspaces, broader
independent reviews and service-specific lifecycle qualification.
No production deployments, release asset uploads or live financial operations
took place.
