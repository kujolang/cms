# CMS plugin hardening, native scheduling and archive verification

## Repository and scope

CMS is the Kujo content runtime and portable extension host. This fix-mode pass covers all 50 plugin packages and the native scheduler and release workflow they depend on. The branch is `codex/cms-extension-ecosystem`. Baseline `494ba51e1eeb480952ad919f3b54a3d07a38103e` contains the [previous per-plugin hardening pass](cms-plugin-hardening-follow-up.md). The tested source for this pass is `5ac7ff1263a317ad3020a5218bd16d84ec446dd8`. Relevant integrations are CMS compose and the native scheduler, Kujo runtime versions used by the hosted gate, the separately pinned Ability MCP bridge, the packaged Node connectors, SQLite and release receipts.

## Findings and changes

| ID | Priority | Finding and evidence | Action and status |
| --- | --- | --- | --- |
| H01 | P0 | Editorial Workflow verified queued content on connector reads, while the native scheduler could publish independently. Scheduler selections and writes also used separate statements. | `1c70585` captures a review snapshot in the compose transaction. `5ac7ff1` shares a SQLite eligibility view between the native API and background worker. The API uses one bounded write per transition and reports the IDs it actually changed. Drifted schedules stay queued. |
| H02 | P0 | A queued assignment returned to CMS draft had no path back to review. | `1c70585` lets the assigned reviewer request changes after CMS confirms draft status. Unit tests exercise the reviewer role, old schedule removal and fresh review. |
| H03 | P1 | Inbox and moderation routes parsed coercible numbers, or silently accepted ambiguous filters. Resource inventory could advertise a page beyond its limit. | `5f4ab05` checks decimal offsets, supported keys and duplicate filters at the affected route boundaries. Memberships ends its supported inventory page range with `truncated: true` for imported or legacy databases with additional rows. The regression fixture covers those records in `2049ef0`. |
| H04 | P1 | CI verified receipt identity and selected native cases from ZIPs. Many package suites still executed only from source, which could conceal missing ZIP contents. | `7ffc598` verifies pins, stages all 50 ZIPs, and executes every packaged `npm test`. Campaign Manager uses the exact extracted Analytics companion. Success prints an aggregate receipt and `--details` adds the per-package counts. |

## Compatibility and security

The native database gains an idempotently initialized table, eligibility view and cleanup trigger. The table stores reviewed values and canonical term IDs for active reviewed schedules. Ordinary schedule paths, schedules created before this hook, and other guarded compose clients continue with their existing behavior. The scheduler keeps existing success response fields and batch limits. Failed transition statements return the existing `scheduler_failed` category. The return-to-draft recovery action uses the existing role, version check and endpoint. No dependency, external provider interface, CLI flags, plugin manifest schema, or environment names changed. The stricter report input contract rejects malformed, duplicate or unknown query fields where listed below. Persisted plugin records remain readable.

The native fix covers reviewed schedules created on a CMS runtime containing this patch. Existing schedules without a native snapshot have no equivalent scheduler enforcement. Their contents can be reviewed manually and rescheduled through the current workflow if required. This is the compatibility boundary for the prior [hardening finding](cms-plugin-hardening-follow-up.md#compatibility-and-open-risk).

## Checklist coverage and measurements

- Phases 0–2 and 7–10 used the pinned package inventory, source router and storage behavior, prior per-plugin evidence, native scheduler and compose transaction, and the report consumers. High-confidence changes are in the ledger above.
- Phases 3–4 and 6 checked scheduler batch limits, per-row work and archive staging ownership. The native API now issues one database statement per transition direction. At both 500-row batch caps, code inspection reduces the database statements for selection and updates from 1,002 to two, excluding audit writes. The worker already used bulk writes and now shares the same eligibility view. The new table has one row per tracked schedule and deletes its snapshot when the entry leaves the scheduled state. The archive runner cleans up its work directory and emits concise receipts. No latency, memory, storage, or token improvement was benchmarked.
- Phases 5 and 15 checked the manifest Ability and connector inventory and the packaged report contract. Boundary validation keeps existing summary and detail projections. The exact archive gate can report a failing package without changing registered tools or hiding test output.
- Phases 11–14 and 16–18 verified pinned build artifacts, reran behavioral regressions, added the exact ZIP gate, updated the workflow and adapter docs, and preserved uncertain compatibility code. The pass used deterministic local/provider fixtures. Live provider delivery and production deployment are outside this pass. No changes in other repositories are required.

## Per-plugin evidence

The fresh pass covered the package manifest, archive receipt and extracted test entry point for every plugin. Package-specific source changes follow the finding ledger. Detailed earlier source-review dispositions remain in the [preceding per-plugin audit](cms-plugin-hardening-follow-up.md).

| ID | Package | Runtime | Exact ZIP tests | Additional fix in this pass |
| --- | --- | --- | ---: | --- |
| P01 | Content Blocks | browser | 9 | — |
| P02 | Page Builder | connector | 7 | — |
| P03 | Custom Fields | hybrid | 11 | — |
| P04 | Content Models | connector | 8 | — |
| P05 | Editorial Workflow | connector | 12 | Native reviewed publication and queued-draft recovery |
| P06 | Content Templates | hybrid | 11 | — |
| P07 | Media Manager | connector | 4 | — |
| P08 | Redirect Manager | connector | 7 | — |
| P09 | Localization | connector | 9 | — |
| P10 | Content Importer | connector | 5 | — |
| P11 | SEO Toolkit | browser | 9 | — |
| P12 | Schema Builder | browser | 11 | — |
| P13 | Analytics | hybrid | 7 | — |
| P14 | Newsletter | connector | 9 | Subscriber list filters |
| P15 | Forms Builder | hybrid | 7 | Inbox page offset |
| P16 | Popup Builder | hybrid | 4 | — |
| P17 | Social Publisher | connector | 7 | Post list page offset |
| P18 | Search | connector | 10 | — |
| P19 | Campaign Manager | browser | 6 | — |
| P20 | Reviews & Testimonials | hybrid | 4 | — |
| P21 | Commerce | connector | 8 | — |
| P22 | Payments | connector | 7 | — |
| P23 | Memberships | connector | 5 | Resource, grant and audit filters and resource continuation |
| P24 | Subscriptions | hybrid | 5 | — |
| P25 | Digital Downloads | connector | 3 | — |
| P26 | Discounts & Coupons | connector | 4 | Coupon inventory filters |
| P27 | Shipping | connector | 4 | — |
| P28 | Taxes | connector | 6 | — |
| P29 | Donations | hybrid | 6 | Contribution history filters |
| P30 | Affiliate Manager | connector | 3 | — |
| P31 | Bookings | connector | 8 | — |
| P32 | Events | connector | 5 | — |
| P33 | Directories | browser | 4 | — |
| P34 | CRM | connector | 4 | — |
| P35 | Lead Manager | connector | 4 | — |
| P36 | Learning Management | connector | 4 | — |
| P37 | Community | connector | 5 | Moderation and discussion filters |
| P38 | Comments | connector | 4 | — |
| P39 | Job Board | connector | 3 | — |
| P40 | Client Portal | connector | 4 | — |
| P41 | Backup & Restore | browser | 1 | — |
| P42 | Security Center | connector | 5 | — |
| P43 | Performance | connector | 5 | — |
| P44 | Accessibility | browser | 6 | — |
| P45 | Privacy Manager | connector | 6 | — |
| P46 | Activity Log | connector | 1 | — |
| P47 | Automation | hybrid | 5 | — |
| P48 | AI Editorial Assistant | connector | 6 | — |
| P49 | Publishing House | connector | 3 | — |
| P50 | Agent Control Center | connector | 5 | — |

## Verification receipt

| Check | Result |
| --- | --- |
| Rebuild from `494ba51`, compare each detached SHA-256 pin and run extracted `npm test` with the exact Analytics companion | Baseline 50 ZIPs, 294 tests |
| `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` | 50 detached plugin ZIPs, 296 cases passed. The script runs `node ecosystem/scripts/certify.mjs --artifact-check --summary` first. |
| `node ecosystem/scripts/certify.mjs --summary` | 99 certified missions, 90 candidate archives, zero invalid artifacts |
| `kujo test-run tests/cms_contract_tests.kujo` | 40 tests passed locally |
| `CMS_TEST_PORT=24681 bash scripts/integration-stage3-round3-scheduler.sh` | Native due publication, unpublication and repeated tick passed locally |
| `node --test --test-concurrency=2 --test-name-pattern='P05\|P14\|P23\|P26\|P37' ecosystem/scripts/verify-native-packages.mjs` | Five native tests passed with local Kujo 1.10.0. Includes API and worker guarded publication and affected protected list routes. |
| `python3 scripts/test-worker-claims.py` | Both worker claim regressions passed locally. |
| [Hosted CMS expansion acceptance](https://github.com/kujolang/cms/actions/runs/48865254685) | Both jobs passed on `5ac7ff1`, including the exact ZIP gate, compatibility and composition checks, and the native core release gate. |

An earlier hosted attempt failed on a Memberships fixture that used current write limits to create historical data. The final fixture creates those rows in a legacy database directly and rebuilds the package pin. The same earlier attempt failed in the worker-claim step without surfacing its child process output. The test now retains that output on failure, and the final source passed the hosted core gate.
