# CMS expansion starting baseline

This file records the initial audit and first checkpoint. See the
[current verification report](verification-2026-12-09.md) for later results.

## Released and local baselines

GitHub latest releases and default branch heads were queried on December 9, 2026. Checkout
identities describe the source at the start of this work. CMS development started
from the current upstream head rather than the local baseline.

| Repository | Starting local checkout | GitHub default branch head | Latest GitHub release |
| --- | --- | --- | --- |
| kujo | `34dd11e5` | `34dd11e5` | v1.10.0 |
| cms | `1ed3083` | `2be6ff6` | v1.2.1 |
| cms-example | `fd9ecc6` | `1c43b0a` | v1.2.0 |
| cms-field-notes-theme | `7cd4e8e` | `2208d99` | v1.0.3 |
| cms-contact-form | `b8bb8ee` | `8d2ab42` | v1.0.1 |
| software-factory | `8c9d6bc` | `8c9d6bc` | 0.2.0 |

Field Notes and Contact Form archives were downloaded from the version-specific
release URLs. Both SHA-256 values matched GitHub's API results and the pinned
CMS ZIP install receipts. Both registered inactive in a fresh SQLite database.
The [Field Notes receipt](cms-field-notes-theme.json) and
[Contact Form receipt](cms-contact-form.json) bind the artifacts independently
of their repository checkouts. Contact Form's starting local source passed 6 tests.

## Runtime contracts

On an isolated Kujo 1.10.0 CMS with SQLite schema 13:

| Surface | Observed status |
| --- | --- |
| `GET /v1/contract`, `GET /v1/openapi.json` | 200 anonymously |
| `GET /v1/extensions/contracts`, `GET /v1/extensions/catalog` | 200 anonymously |
| `GET /v1/extensions/manage` | 401 anonymously, 200 as operator |
| `GET /v1/extensions/navigation`, `GET /v1/extensions/ai` | 200 as operator |
| `GET /v1/abilities`, `GET /v1/ai/connectors` | 200 as operator |
| Published entries, media, navigation and WebMCP | Exercised by the release gate |
| Detached ZIP digest and kind binding | Positive and negative integration checks passed for both routes |
| ZIP replacement | Theme and plugin retained settings, ID and active status in isolated integration |
| Installed runtime deployment | Selected theme records and enabled plugin contributions exist. Build, promotion and rollback require separate runtime operations. |

The original CMS checkout passed 39 contract tests. The upstream CMS baseline
passed 40 contract tests and the full release gate with 10 budget samples and
30 operational-load samples per route. The gate exercised pagination,
authorization, tenant boundaries, release-port safety, migrations, background
jobs, graceful restart and performance budgets. Baseline operational-load p95
was 0.131 s for health, 0.155 s for entries and 0.079 s for plugins on this host.
These values characterize one local fixture run.

The Studio baseline command on the original checkout failed with missing
dependencies. The host reached ENOSPC during dependency setup, leaving the
first clean install incomplete. Software Factory's local test run hit the
same storage condition and exited nonzero. The Docker socket was unavailable.
No model-backed Software Factory execution, isolated Workcell qualification,
or Factory acceptance receipts were produced.

## Related local tooling

Versions below come from the named checkout's package metadata. The references
describe interfaces available in source, with their own qualification and
runtime requirements.

| Checkout | Local identity | Observed interface |
| --- | --- | --- |
| site-kit | 1.2.0 at `754c12f` | Frontend starter and UI assets |
| dispatch | 1.4.1 at `18b5c73` | Workflow runs and inspection |
| workcell | 1.3.0 at `bc3f47a` | Isolated runtime execution |
| spec | 1.0.2 at `cd548f6` | Versioned task specifications |
| eval | 1.1.0 at `135f606` | Deterministic checks |
| shipcheck | 1.0.2 at `7eedd9e` | Release-readiness gates |
| runledger | 1.2.1 at `ab0ec5d` | Run receipts |
| packwrite | 1.1.1 at `b846753` | Agent execution packs |
| kujo-foreman | 0.1.0 at `f7544c1` | Foreman workspace oversight |
| publishing-house-factory | 0.1.0 at `639b6c3` | Separate editorial factory |
| agents-sdk | 1.1.3 at `61e9ad9` | Agent runtime primitives |
| ai-sdk | 1.2.0 at `4316452` | Provider SDK primitives |
| mcp | 1.3.3 at `0a9c18f` | MCP manifests and adapters |
| kujo-agents | `0f70690` | Agent catalog source |
| kennel | 1.2.1 at `8e12896` | Package resolver and registry |

## Current gaps

The [ledger](../mission.json) records package state individually. The
standalone catalog and Studio discovery cover the two existing distributions;
local catalog generation can add built expansion archives. Runtime
deployment and rollback, extension-owned Studio workspaces, blueprint
installation, commerce interoperability, broad accessibility review and
certification remain open. Compatibility metadata is descriptive until the
appropriate CMS/package combination passes acceptance tests.

The ready-to-release count is 0 new themes, 0 new plugins and 0 blueprints.
Package source, ZIPs and documented tests may be available while further
review or integration criteria remain open.

## Expansion checkpoint

The review branches are [CMS](https://github.com/kujolang/cms/tree/codex/cms-extension-ecosystem),
[Studio](https://github.com/kujolang/cms-example/tree/codex/cms-expansion-studio)
and [Contact Form package verification](https://github.com/kujolang/cms-contact-form/tree/codex/cms-contact-form-package-checks).
The workspace uses independently versioned package directories and local build artifacts.
The release commands and local setup are in the [walkthrough](../README.md).

| ID | Package | ZIP evidence | Observed acceptance |
| --- | --- | --- | --- |
| T03 | [Journal](../packages/journal-theme/README.md) | [Detached receipt](journal-theme.json) | 5 tests, build, installed and configured, published rendering, mobile/tablet/desktop screenshots, content preservation through CMS theme switching |
| P01 | [Content Blocks](../packages/content-blocks/README.md) | [Detached receipt](content-blocks.json) | 3 tests, pinned installation, clean archive inspection, real published metadata read and rendered, anonymous draft excluded |
| P08 | [Redirect Manager](../packages/redirect-manager/README.md) | [Detached receipt](redirect-manager.json) | 5 tests and separate live test, activation, health, four Abilities, request-bound approval and receipt, fallback, deactivation and preserved rules |
| P18 | [Search](../packages/search/README.md) | [Detached receipt](search.json) | 5 tests and separate live test, weighted anonymous projection, filters, draft and exclusion rules, immediate suppression after unpublishing, three Abilities and approved refresh |

The shared local catalog was browsed in the browser, including a search which
returned Redirect Manager as the only match. The package inventory tests
checked identity coverage and the acyclic dependency graph. Kujo Spec
validated five contracts in strict mode. Six pinned archives installed
inactive on a disposable CMS and matched their recorded digests.

Studio passed 15 focused tests, strict targeted TypeScript checks and a live
session-to-CMS test that uploaded the pinned Redirect Manager ZIP and checked
its inactive registration and digest. The clean full Studio dependency
installation hit ENOSPC, leaving its browser/build check open. The upstream CMS
release gate passed. Post-change CMS passed 40 contract tests, the live hardening
suite and the integrated gate through graceful restart. The host ran out of
space during the operational load backup copy, and a later operational-load
retry exited while starting the migration fixture. The later run's 30-sample p95
was 0.076 s for health, 0.070 s for entries and 0.088 s for plugins.
A three-sample operational-load rerun passed startup, migration, 200 health
requests, backup and restore. A separate ten-sample post-change benchmark
passed the configured performance budgets. The post-change verification
completed across those runs.

The released Contact Form v1.0.1 ZIP installed but its published test command
failed on a missing script. Source commit `cf2b262` includes the verification
suite and deterministic packer. The fresh checkout and rebuilt ZIP each passed
11 tests. Repackaging the extracted candidate reproduced the same bytes.
The publicly distributed release remains the version-specific archive recorded
in the existing catalog. The released Field Notes archive installed; clean
frontend dependency setup hit ENOSPC.

Independent implementation reviews checked Journal, Redirect Manager,
Content Blocks, Search, and the Studio intake. The Content Blocks review found
a cross-origin caption loading issue. The renderer now requests anonymous
CORS and has a markup regression check. Pairwise coverage presently includes
Studio with Redirect Manager and CMS delivery with Journal, Content Blocks,
and Search. Dedicated Studio configuration workspaces, theme promotion and
rollback, full compatibility, blueprint import and all blueprints remain open.
The package candidates are locally exercisable, with no new release-ready
package counted under the mission definition of done.

RunLedger receipt `2026-12-09-codex-cms-expansion-release-checkpoint-001`
covers the final verification checkpoint. Its source is the F01 contract and
its terminal status reflects the incomplete expansion. It is stored locally
in `ecosystem/dist/runledger`.
