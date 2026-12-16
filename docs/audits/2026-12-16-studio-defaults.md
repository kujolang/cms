# Studio defaults · 16 December 2026

This follows the [portfolio assessment](2026-12-16-cms-extension-portfolio-review.md) and [first implementation](2026-12-16-cms-portfolio-implementation.md). The comparison starts at CMS 3caa0a8 and Studio 360932e. Pair CMS ca7b956 with the corresponding expansion Studio. No changes to main, package versions or provider activation.

## Findings and decisions

| Priority | Reproduced behavior | Resolution and evidence |
|---|---|---|
| P0 | An existing Studio page sent creation-only fields to atomic compose. The native route returned HTTP 400 for content_type_key. | Project the eight accepted fields. Keep author and model immutable and store SEO in metadata. The fresh-site test now creates, edits, publishes and renames a designed draft. |
| P1 | Earlier public addresses disappeared after a rename. | Optional lookup uses an indexed published revision and the current public destination. A current route always wins. Draft-only and unpublished targets return no alias. No external destinations or chains. |
| P1 | An editor link outside the latest 200 records could open a blank form. | Load missing edit targets by ID and return a missing page for unknown IDs. Revision history stages the selected text and design without publishing. |
| P1 | Search initially fetched two full lists for the header and missed older content. Encoded fields returned HTTP 400 and a two-word query found no match. | No header list fetches on initial render. Search issues two limited public queries after a 200 ms pause, projects only result fields and returns at most eight results. A 52-entry regression verifies an older match and draft exclusion. Native search, SEO and activity parse decoded queries once. |
| P1 | Activity required a separately hosted SQLite reader. | Native HTTP history exposes seven fields, with a 50-row page and separate export permission. The configured operator remains available. Access tests cover anonymous, denied, permitted and export cases. |
| P1 | Account users had no Studio control for an optional privacy policy. | The account screen uses a configured server origin and a native session. A live local Privacy Manager test covers grant, stale revision, withdrawal and cross-origin rejection. No anonymous tracking or third-party consent enforcement is implied. |
| P2 | The catalog obscured included tools, the SEO toolkit was detached and media descriptions were generated from titles. | Included tools have links before installation. The adapted MIT toolkit compares up to 100 articles and 100 pages per batch, without outgoing probes. Cover descriptions, model selection and block fallback are integrated into the editor. |

## Verification scope

Run the CMS expansion acceptance workflow, then run npm run check from Studio with CMS_REPO set to this checkout. The Studio workflow pins the tested backend. The new tests live in verify-portfolio-access.test.mjs, studio-defaults.test.mjs, activity-workspace.test.mjs, page-composition.test.mjs and rendered-html.test.mjs.

[CMS acceptance](https://github.com/kujolang/cms/actions/runs/49827217730) passed both jobs, including 372 exact plugin ZIP tests, 296 combined passes with two fixture skips and 30 native package checks. The two Factory cases and the four Campaign Analytics tests passed separately with the local retained fixtures. Certification found 99 certified missions and 90 valid artifacts. [Studio integration](https://github.com/kujolang/cms-example/actions/runs/49828885795) passed for the runtime and fresh-site suite. Eight existing navigation lint warnings remained. The dependency audit reported zero known findings.

These changes add no dependencies, agent registrations, additional privileged tools or scheduled background operations. Content comparisons run on demand and are limited to the displayed batch. Older addresses require retained published revisions. The default database seeds an inactive Analytics Connector record. It does not enable collection. Advanced service features still require their own activation, permissions and credentials. No production throughput, universal accessibility or independent provider behavior is certified here.

[Final Studio check at 721d322](https://github.com/kujolang/cms-example/actions/runs/49829531474) passed. The final rendered-worker regression signs in, opens the default tools, saves a draft, publishes its blocks, checks the public markup and image description, renames the page and verifies the HTTP redirect and destination. This test passed locally as well. The expanded isolated suite uses a 1,200-request test budget like the CMS blueprint harness. Production rate settings are unchanged. A local full run was interrupted by editing the running shell script, so the full result comes from the clean hosted checkout.
