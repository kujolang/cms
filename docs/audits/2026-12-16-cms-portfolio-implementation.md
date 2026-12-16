# CMS portfolio implementation · 16 December 2026

This records the work against the [80 package review](2026-12-16-cms-extension-portfolio-review.md). The original table generator split strings into characters and truncated the placement and action columns. Commit 0a8e994 restored the full 80 rows from the review notes. Those rows remain recommendations wherever the implementation below does not cover them.

## What changed

- CMS through e0a4cd6 on codex/cms-extension-ecosystem handles course and instructor relationships before pagination. Academy now finds an older lesson even when 200 newer lessons belong elsewhere. Legacy readers retain a bounded fallback.
- All 30 theme packages accept site language and text direction and render styled page documents with prose fallback. The default Studio site includes the same document format. Language settings do not translate content.
- [Studio through 360932e](https://github.com/kujolang/cms-example/commit/360932e) on codex/cms-expansion-studio embeds the visual builder in the page form. Apply updates the draft and the editor still controls saving and publication. It also provides reusable draft files, preview diagnostics, basic structured data, preserved social and SEO edits, an opt-in newsletter destination and Analytics filters. Administrators can create models using eight field types. Existing models also support group and repeater editing. Migration and rollback planning remain separate.
- Studio groups the 50 plugins by use and gives all 80 installed products a specific manual check. Setup reports project nonsecret status from CMS. Service integrations still need operator configuration. An active package does not demonstrate a working provider.
- Forms accepts an optional single HTTPS frame parent for public forms. Search batches up to five public eligibility checks. Analytics supports filtered and empty-day reporting. Backup drills check a disposable database restore. Privacy requests track separate external store attestations. Commerce bounds concurrent product reads and requires verified physical fulfillment in production.
- All extension versions remain at 1.0.0. No branch was merged, live provider enabled or release published.

## Evidence

[CMS acceptance](https://github.com/kujolang/cms/actions/runs/49822833595) passed both jobs. All 50 ZIP suites passed with 372 passing tests. The combined suite passed 293 with two fixture skips. All 30 native package tests passed. The two omitted Factory cases passed locally using the retained public demo run at Factory 639b6c3. The optional Campaign Manager and Analytics integration also passed locally, four tests with no skips. The deployment [matrix](https://github.com/kujolang/cms/actions/runs/49817947126) passed all eight jobs for the theme changes. The certification summary counted 99 missions, 90 artifacts and zero invalid artifacts.

[Studio integration](https://github.com/kujolang/cms-example/actions/runs/49824348331) passed against e0a4cd6 including build, types, rendered HTML, operator tests and dependency audit. Lint reported eight navigation warnings. A separate headless browser harness added a text block, applied it and checked public renderer output. It did not perform a signed-in publish and rollback across every theme.

The access regression installs all 80 manifests on a disposable CMS. It checks 130 settings and inspection reads using the intended role, the other administrator role, another site's session, anonymous access and revoked sessions. This scope excludes connector-specific writes and independent data stores.

## Local delivery measurements

Run `node --test ecosystem/scripts/benchmark-portfolio.mjs` with SQLite and the CMS runtime. A disposable database contains one matching public lesson, a matching draft and unrelated public lessons. Each state measures a first request, 20 sequential reads and five concurrent requests. The active state enables Content Blocks, Page Builder, Forms, Analytics and Search. The query returns the same 598 bytes in each case.

| Lessons with five active plugins | Median before → after index (ms) | p95 before → after (ms) |
|---|---:|---:|
| 20 | 5.13 → 5.17 | 7.64 → 6.85 |
| 201 | 5.66 → 5.53 | 7.54 → 7.38 |
| 10,000 | 23.67 → 15.59 | 25.92 → 16.44 |

At 10,000 rows the slowest concurrent read fell from 98.68 to 59.53 ms. After indexing the median was 15.22 ms bare and 15.48 ms with those packages installed and inactive. These are local observations for one query. They do not measure external services, browser performance or production capacity.

## Remaining scope

The individual product backlog in the review includes specialized commerce and scheduling workflows, campaign controls, import recovery, editorial migrations, destination-specific delivery evidence and per-theme journeys. Manual checks in Studio are guidance. They do not implement those workflows or certify their results. Outstanding verification includes real device and assistive technology reviews, role parity across connector UI, API, CLI and MCP operations, and independent provider reconciliation. The payment, donation and subscription integrations remain simulations. Database recovery excludes uploaded media and external stores. A privacy receipt records an operator attestation and does not perform remote erasure.
