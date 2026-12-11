# CMS plugin codebase hardening

## Scope and baseline

This pass reviews the 50 first-party CMS plugin codebases under `ecosystem/packages`. They ship as independent ZIPs from the single `kujolang/cms` Git repository. The branch is `codex/cms-extension-ecosystem`. The baseline is `6b01316bf025f2a6d08db2477ae2a33993d8e8f9` from the [previous hardening pass](cms-plugin-hardening-native-and-archives.md). The verified code revision for this pass is `0cfa74002a1dee201ad5bd9a5983f655f4e2e686`.

Before edits, the archive gate passed 296 cases across the 50 pinned packages. CMS, SQLite, the Node connector runtime and detached release receipts are shared dependencies. Per-package integrations include checkout and payment quotes, reporting, and local Dispatch and Factory workflows. Changes belong to 28 package codebases. Shared backend code and package versions stayed at the baseline.

## Findings and implementation

| ID | Priority | Evidence and root cause | Implementation and status |
| --- | --- | --- | --- |
| PKG-01 | P0 | Fourteen package CLIs opened a caller-provided path with a blocking read flag. Several also accepted any descriptor type. Redirect Manager parsed a single read as the whole CSV. | `76a1a09` opens these paths nonblocking, checks the opened descriptor is regular, and completes bounded CSV reads before parsing. The 14 CLI regressions check error output through the actual commands. |
| PKG-02 | P0 | Affiliate Manager and Publishing House request parsers, plus selected Commerce, Digital Downloads, Client Portal, Forms Builder and Directories response paths, decoded malformed UTF-8 using replacement characters. Commerce accepted malformed shipping rule revision metadata. Affiliate Manager could interpret duplicate report filters ambiguously. | `b478dab` rejects invalid encoding before use, validates Checkout service objects and shipping revisions, and rejects duplicate or unsupported affiliate report keys. The release suite covers affected requests, quotes, entitlements, reports and workspace rendering. Client Portal also opens the private attachment before reading through its existing regular-file checks without blocking on special files. |
| PKG-03 | P1 | Automation recovered Dispatch reports by checking path metadata before an independent read, and enumerated the entire run directory before checking its cap. | `e35aefa` stops after the first entry beyond the 30-entry cap, verifies the opened report descriptor and reads at most the established 128 KiB before strict parsing. The retry regression verifies refusal and successful reuse of an intact report. |
| PKG-04 | P1 | Several startup commands read operator files without checking the opened file type or enforcing a byte limit. Bookings checked path metadata separately from its later read. Popup Builder decoded an otherwise bounded configuration with UTF-8 substitution. | `0cfa740` adds bounded descriptor-based startup validation to eight loaders and strict UTF-8 to Popup Builder. Together with Client Portal, ten startup configurations have command-level regression coverage for file type, size and encoding. |

## Compatibility and resource behavior

CLI names, URL paths, credentials, response projections, storage schemas, and release versions retain their existing contracts. Existing regular-file symlink use is preserved for operator payloads and configuration where already supported. The stricter input boundaries reject malformed UTF-8, ambiguous affiliate filters, non-regular inputs and oversize configs. Bookings, Client Portal and Popup Builder use their established 128 KiB, 256 KiB and 64 KiB limits. The newly bounded startup loaders use 4 MiB. Configured upstream shipping revisions must match the shipping provider's supported integer range. These are input correctness changes and do not require data migration.

Across all 50 candidate receipts, ZIP size increased from 1,021,322 to 1,025,376 bytes, a 4,054-byte increase. Resource improvements are code-supported bounds on descriptor reads and directory enumeration. Latency, memory high-water marks and token consumption were not benchmarked.

## Checklist coverage

- Phases 0–2 and 10–11 used the package source entry points, manifest interfaces, detached pins, integration contracts and the baseline archive suites. The package-specific inventory below records exercised boundaries. Public schemas, dependencies and compatibility layers were retained.
- Phases 3–4 and 6 covered bounded input reads, whole-response handling, and retry evidence enumeration. The Dispatch and configuration fixes preserve bounded diagnostics through existing errors. Package archive verification retains detailed failure output and concise success receipts.
- Phases 5 and 15 checked agent-facing CLI/report parity, diagnostic scope, and the package Ability/connector inventory. Successful output and tool schemas stay stable. No provider prompt or MCP schema changes were justified.
- Phases 7–9 checked malformed input, descriptor ownership, upstream trust, retained role checks and on-disk recovery. The package tests use local fixtures and do not exercise live external providers.
- Phases 12–14 and 16–18 added boundary regressions, refreshed candidate pins, verified the full catalog, and retained supported commands and dependencies. No cross-repository source changes are required.

## Per-plugin evidence

| ID | Plugin | Inspected files | Boundary | Outcome | Exact ZIP tests |
| --- | --- | --- | --- | --- | ---: |
| P01 | Content Blocks | `blocks.mjs` and `cli.mjs` | Document validation, rendering and local JSON input | Opened file nonblocking before confirming it is regular. | 9 |
| P02 | Page Builder | `pages.mjs` and `server.mjs` | Compose hashes, preview and authenticated editor client | Verified existing boundary. | 7 |
| P03 | Custom Fields | `fields.mjs`, `cms.mjs` and `cli.mjs` | Typed field validation, CMS relationship lookup and CLI JSON | Validated regular CLI input before bounded parsing. | 11 |
| P04 | Content Models | `models.mjs` and `server.mjs` | Model schema parsing, preview and application | Verified existing boundary. | 8 |
| P05 | Editorial Workflow | `workflow.mjs` and `server.mjs` | Review versions, queued publication checks and scoped calendar | Verified existing boundary. | 12 |
| P06 | Content Templates | `templates.mjs` and `cli.mjs` | Template substitution, metadata projection and local file loading | Verified existing boundary. | 11 |
| P07 | Media Manager | `collections.mjs` and `cli.mjs` | Collection scope, private database and operator CLI | Validated regular CLI input before bounded parsing. | 4 |
| P08 | Redirect Manager | `store.mjs`, `frontend.mjs` and `cli.mjs` | Reviewed imports, lookup results and CSV ingestion | Validated regular CSV files and completed partial reads up to the established byte limit. | 7 |
| P09 | Localization | `server.mjs` and `locales.mjs` | Public variant projection, fallback and startup configuration | Bounded strict UTF-8 startup configuration. | 9 |
| P10 | Content Importer | `import.mjs` and `server.mjs` | Source validation, conversion and authenticated apply | Verified existing boundary. | 5 |
| P11 | SEO Toolkit | `discovery.mjs`, `index.mjs` and `cli.mjs` | Discovery paths, bounded site fetches and probe reports | Verified existing boundary. | 9 |
| P12 | Schema Builder | `index.mjs` and `cli.mjs` | Schema diagnostics, URL normalization and bounded local JSON | Verified existing boundary. | 11 |
| P13 | Analytics | `server.mjs` and `client.mjs` | Ingestion allowlists, retention and breakdown pagination | Verified existing boundary. | 7 |
| P14 | Newsletter | `provider.mjs`, `store.mjs` and `cli.mjs` | Provider receipts, assignment and campaign draft CLI | Validated regular campaign files before bounded parsing. | 9 |
| P15 | Forms Builder | `form.mjs`, `server.mjs` and `cli.mjs` | Input validation and submission-report CLI | Rejected invalid UTF-8 in summary and overview reports. | 7 |
| P16 | Popup Builder | `config.mjs` and `server.mjs` | Trigger validation, configuration limits and active content | Rejected invalid UTF-8 in configuration at the existing byte limit. | 4 |
| P17 | Social Publisher | `service.mjs`, `provider.mjs` and `server.mjs` | Approved account delivery, retry state and post filters | Verified existing boundary. | 7 |
| P18 | Search | `index.mjs` and `server.mjs` | Bounded indexing, public-result revalidation and telemetry | Verified existing boundary. | 10 |
| P19 | Campaign Manager | `analytics.mjs` and `cli.mjs` | Companion Analytics scope, date coverage and aggregation | Verified existing boundary. | 6 |
| P20 | Reviews & Testimonials | `server.mjs` and `browser.mjs` | Moderation revisions, visible projections and browser form submissions | Verified existing boundary. | 4 |
| P21 | Commerce | `pricing.mjs`, `catalog.mjs` and `orders.mjs` | Checkout provider payloads, shipping evidence and stock reconciliation | Rejected malformed provider JSON and invalid shipping revisions before quoting. | 9 |
| P22 | Payments | `stripe.mjs`, `recurring.mjs` and `store.mjs` | Provider identity, recurring invoices and durable settlement evidence | Verified existing boundary. | 7 |
| P23 | Memberships | `memberships.mjs`, `server.mjs` and `cli.mjs` | Grant permissions, private resources and CLI JSON | Validated regular CLI input before bounded parsing. | 5 |
| P24 | Subscriptions | `provider.mjs` and `store.mjs` | Plan identity, billing replay, entitlement delivery and revocation | Verified existing boundary. | 5 |
| P25 | Digital Downloads | `server.mjs` and `claims.mjs` | Private delivery, entitlement decoding and startup policy | Rejected malformed upstream JSON and bounded startup configuration. | 3 |
| P26 | Discounts & Coupons | `discounts.mjs`, `server.mjs` and `cli.mjs` | Coupon versions and quotas, redemption reporting and CLI JSON | Validated regular CLI input before bounded parsing. | 4 |
| P27 | Shipping | `quotes.mjs`, `fulfillment.mjs` and `server.mjs` | Rate revision, order capability and startup rules | Bounded strict UTF-8 startup configuration. | 4 |
| P28 | Taxes | `stripe.mjs`, `records.mjs` and `server.mjs` | Tax receipt reconciliation, scoped totals and startup provider settings | Bounded strict UTF-8 startup configuration. | 6 |
| P29 | Donations | `server.mjs` and `store.mjs` | Checkout scope, donor records, replay and contribution history | Verified existing boundary. | 6 |
| P30 | Affiliate Manager | `server.mjs` and `attribution.mjs` | Conversion body, settlement evidence, filters and startup configuration | Rejected malformed UTF-8 and ambiguous report filters. Bounded startup configuration. | 3 |
| P31 | Bookings | `schedule.mjs`, `store.mjs`, `server.mjs` and `cli.mjs` | Reservation state, schedule configuration and CLI JSON | Validated regular CLI input and bounded startup configuration. | 8 |
| P32 | Events | `events.mjs`, `server.mjs` and `cli.mjs` | Registration state and receipt association, plus CLI JSON | Validated regular CLI input before bounded parsing. | 5 |
| P33 | Directories | `index.mjs` and `cli.mjs` | Public listing projection, faceted search and CMS response decoding | Rejected malformed UTF-8 in CMS responses. | 4 |
| P34 | CRM | `crm.mjs`, `server.mjs` and `cli.mjs` | Owner scope, contact reports and CLI JSON | Validated regular CLI input before bounded parsing. | 4 |
| P35 | Lead Manager | `leads.mjs`, `server.mjs` and `cli.mjs` | Operator scope, retention and CLI JSON | Validated regular CLI input before bounded parsing. | 4 |
| P36 | Learning Management | `learning.mjs`, `server.mjs` and `cli.mjs` | Member progress and historical attempts, plus CLI JSON | Validated regular CLI input before bounded parsing. | 4 |
| P37 | Community | `community.mjs`, `server.mjs` and `cli.mjs` | Group visibility, moderation reports and CLI JSON | Validated regular CLI input before bounded parsing. | 5 |
| P38 | Comments | `comments.mjs` and `server.mjs` | Moderation state, comment hierarchy, public reads and pagination | Verified existing boundary. | 4 |
| P39 | Job Board | `jobs.mjs` and `server.mjs` | Job scope and the 3,000-applicant active ceiling | Verified existing boundary. | 3 |
| P40 | Client Portal | `files.mjs`, `server.mjs` and `workspace.mjs` | Private attachment handles, startup configuration and workspace responses | Opened attachments nonblocking, bounded startup configuration and rejected malformed workspace JSON. | 4 |
| P41 | Backup & Restore | `cli.mjs` | Bounded restore receipts, snapshot hashes and restore destination checks | Verified existing boundary. | 1 |
| P42 | Security Center | `review.mjs`, `activity.mjs` and `server.mjs` | Anonymous probe evidence, authorized reports and startup configuration | Bounded strict UTF-8 startup configuration. | 5 |
| P43 | Performance | `measure.mjs` and `server.mjs` | Probe coverage, cache invalidation and startup performance budgets | Bounded strict UTF-8 startup configuration. | 5 |
| P44 | Accessibility | `index.mjs` and `cli.mjs` | Accessibility findings cap, report reconciliation and bounded input | Verified existing boundary. | 6 |
| P45 | Privacy Manager | `privacy.mjs`, `server.mjs` and `cli.mjs` | Request identity, export authorization and CLI JSON | Validated regular CLI input before bounded parsing. | 6 |
| P46 | Activity Log | `audit.mjs` and `server.mjs` | Sanitized activity projection, cursors and reporting limits | Verified existing boundary. | 1 |
| P47 | Automation | `dispatch.mjs`, `contracts.mjs` and `store.mjs` | Retry evidence reuse, bounded reports and persisted run state | Bounded directory inventory and verified report bytes from a regular file descriptor. | 6 |
| P48 | AI Editorial Assistant | `server.mjs` and `proposals.mjs` | Proposal review, private provider settings and provider JSON validation | Verified existing boundary. | 6 |
| P49 | Publishing House | `factory.mjs`, `handoffs.mjs` and `server.mjs` | Pinned Factory verification, request parsing and idempotent handoff | Rejected malformed UTF-8 before starting Factory work. | 3 |
| P50 | Agent Control Center | `evidence.mjs`, `server.mjs` and `browser.mjs` | Evidence size and digest, operator scope and summary projections | Verified existing boundary. | 5 |

## Verification receipt

| Check | Result |
| --- | --- |
| Baseline `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` | 50 ZIPs, 296 passing cases before edits |
| Final `TMPDIR=/tmp node ecosystem/scripts/verify-plugin-archives.mjs --details` | 50 ZIPs, 298 passing cases |
| `node ecosystem/scripts/certify.mjs --summary` and the archive gate's `--artifact-check --summary` | 99 missions and 90 candidate archives, zero invalid artifacts |
| `node --test ecosystem/scripts/verify-plugin-{file-inputs,encoding}.test.mjs` | 28 boundary tests passed. These include 14 CLI inputs and ten startup configurations. |
| `TMPDIR=/tmp node --test --test-concurrency=2 --test-name-pattern='P03\|P09\|P15\|P16\|P21\|P25\|P27\|P28\|P31\|P40\|P42\|P43\|P47' ecosystem/scripts/verify-native-packages.mjs` | Six selected native fixtures passed from their exact ZIPs on local Kujo 1.10.0: Custom Fields, Localization, Forms Builder, Bookings, Client Portal and Automation. The remaining selected packages have no standalone native fixture and are covered by hosted composition checks. |
| Local listener smoke using extracted candidate ZIPs and their shipped example configurations | All ten configuration entry points started over loopback. Digital Downloads claim policy and the Taxes sandbox calculator also started with their shipped example configurations. No live provider calls were made. |
| [Hosted CMS expansion acceptance](https://github.com/kujolang/cms/actions/runs/48869132434) | Both jobs passed at `0cfa740`, including the exact archive gate, compatibility, native package and composition checks. |

Live external provider and production deployment checks were outside this pass. No additional confirmed issue in scope was left open.
