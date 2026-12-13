# CMS plugin operator contracts

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. The baseline is `314b3e159c617f5dfdddada80bfc89e1d0518b04`. The 50 prerelease plugins remain at 1.0.0. Native CMS, SQLite, Node.js, the CMS Ability bridge and Chromium supplied the relevant verification boundaries.

## Findings

| Priority | Area | Reproduced behavior | Repair |
|---|---|---|---|
| P0 | Settings inspection | All plugin manifests passed the healthy case, but an array in stored settings became an empty object before validation. The legacy plugin fixture also reported unreadable JSON as valid. | Validate the stored settings shape before producing the redacted projection. An unreadable stored configuration returns 409 on the settings endpoint. The inspector identifies it as `invalid_settings`. Settings reads show eligible defaults when they are effective. |
| P1 | HTTP media types | Affiliate Manager and Publishing House returned 415 for legitimate mixed-case `application/json` requests. The same comparison appeared in 16 other package readers. | Normalize case and optional whitespace in 18 JSON readers. The separate Client Portal browser form reader does the same for its form media type. Existing UTF-8 checks, size limits and signed request bytes retain their behavior. See [HTTP Semantics, RFC 9110 §8.3.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.3.1). |
| P1 | Content Importer | The client only inspected the first 200 registered content types. A known type on page two was reported as missing. | Read CMS type pages until all requested names are found or the inventory ends. Refuse non-advancing or repeated evidence. A 10,000-type review ceiling reports an incomplete inventory. |
| P1 | Forms and Reviews | Both browser inboxes inferred continuation from the displayed row count. The last page could hold 25 rows and still have no continuation. | Use each API's `next_offset` and display its truncation flag. Late replies for an older page or filter cannot redraw the current inbox. |
| P1 | Popup Builder | A visible page opened before a delayed campaign's start had no timer to revisit eligibility. | Reevaluate the start boundary in the open tab and then wait the authored delay. Route, visibility, consent, fresh activation and the end boundary still gate display. |
| P1 | SEO Toolkit | The link audit repeatedly normalized every existing link for each suggestion candidate. | Normalize links once per entry and allocate suggestion rows only when enough terms overlap. Verified deep equality of the output on a 200-entry fixture with 35 links per page. |
| P1 | Redirect Manager | Administrative filter reads silently selected the first duplicate value and ignored unrecognized selectors. | Reject ambiguous list, miss and trace selectors with 400. Valid filters and CSV export retain their behavior. |
| P2 | Search | JavaScript array holes bypassed range or identifier checks in ranking weights and preview expectations. | Validate the full array before starting the index or accepting a preview. |

## Package review ledger

The settings inspection regression exercises all 50 manifests before and after saving an invalid settings shape for each. The package-specific column records a runtime boundary covered by this source review and the pinned-archive or native tests.

| Plugin | Reviewed workflow | Package change |
|---|---|---|
| P01 Content Blocks | Structured page and block validation and theme rendering | Existing package behavior exercised. |
| P02 Page Builder | Authenticated draft compose payload and version checks | JSON media type. |
| P03 Custom Fields | Typed choices, repeated records and scheduled relationships | Existing package behavior exercised. |
| P04 Content Models | Native model validation and field migration preview | JSON media type. |
| P05 Editorial Workflow | Review assignment, schedule and queued entry state | Existing package behavior exercised. |
| P06 Content Templates | Bounded template inventory and reused drafts | Existing package behavior exercised. |
| P07 Media Manager | Managed assets, ordered collections and edit conflicts | Existing package behavior exercised. |
| P08 Redirect Manager | Operator rule filters, trace, fallback and CSV verification | Explicit operator query filters. |
| P09 Localization | Locale route, language projection and canonical sorting | Existing package behavior exercised. |
| P10 Content Importer | CMS type lookup, dry run and guarded apply | Type pagination and JSON media type. |
| P11 SEO Toolkit | Canonical internal links, orphan evidence and suggestions | Avoid repeated link normalization. |
| P12 Schema Builder | Input records, domain URLs and safe JSON-LD output | Existing package behavior exercised. |
| P13 Analytics | Breakdown scoping, retained dimensions and report pagination | Existing package behavior exercised. |
| P14 Newsletter | Confirmation, provider receipts and unsubscribed delivery state | Existing package behavior exercised. |
| P15 Forms Builder | Definition revisions, conditional submission and moderation | Honor API pagination and current filter, accept JSON media type variants. |
| P16 Popup Builder | Active campaign window, native dialog and consent | Schedule visible-page reevaluation at campaign start. |
| P17 Social Publisher | Scheduled drafts and provider receipt reconciliation | JSON media type. |
| P18 Search | Weights, synthetic preview expectations and public record eligibility | Reject incomplete JavaScript input arrays. |
| P19 Campaign Manager | Scoped Analytics comparisons and report completeness | Existing package behavior exercised. |
| P20 Reviews & Testimonials | Private moderation pages and published testimonial curation | Honor API pagination and current filter, accept JSON media type variants. |
| P21 Commerce | Order holds, owner scope and guarded pricing | Existing package behavior exercised. |
| P22 Payments | Verified provider receipts, webhook content and refunds | JSON media type. |
| P23 Memberships | Effective memberships and subscription grant scope | Existing package behavior exercised. |
| P24 Subscriptions | Enrollment, signed provider events and entitlement evidence | JSON media type. |
| P25 Digital Downloads | Paid-order claims and buyer-scoped delivery history | JSON media type. |
| P26 Discounts & Coupons | Quota, exact quotes and redemption replay | Existing package behavior exercised. |
| P27 Shipping | Quote requests, fulfillment records and workload filters | JSON media type. |
| P28 Taxes | Quote and provider evidence, currency-specific receipt totals | JSON media type. |
| P29 Donations | Contribution operations and invoice reconciliation | JSON media type and distinct listeners in the exact-archive native fixture. |
| P30 Affiliate Manager | Conversion input and scoped private reporting | JSON media type. |
| P31 Bookings | Shift filters, overlapping reservations and durable schedule data | Existing package behavior exercised. |
| P32 Events | Ticket reservations, verified settlement and host roster reporting | Existing package behavior exercised. |
| P33 Directories | Paginated listing inventory, normalized search and typed draft submission | Existing package behavior exercised. |
| P34 CRM | Owner-scoped contacts, retention and source deduplication | Existing package behavior exercised. |
| P35 Lead Manager | Owner filters, follow-up states and receipt replay | Existing package behavior exercised. |
| P36 Learning Management | Version-aware quiz and progress evidence | Existing package behavior exercised. |
| P37 Community | Moderated discussion and group eligibility | Existing package behavior exercised. |
| P38 Comments | Entry-bound moderation and approved ancestry | JSON media type. |
| P39 Job Board | Public jobs, applicant consent and scoped workflow | Existing package behavior exercised. |
| P40 Client Portal | Assigned project messages and private attachments | Browser form media type. |
| P41 Backup & Restore | Private receipt verification and explicit restore destinations | Existing package behavior exercised. |
| P42 Security Center | Scoped findings, activity review and probe failures | Existing package behavior exercised. |
| P43 Performance | Bounded measurements and unit-preserving comparisons | Existing package behavior exercised. |
| P44 Accessibility | Accessible names, review continuity and contrast | Existing package behavior exercised. |
| P45 Privacy Manager | Authenticated requests and bounded retention review | Existing package behavior exercised. |
| P46 Activity Log | Exact report scopes, cursor and redacted projection | Existing package behavior exercised. |
| P47 Automation | Run approvals, private history and receipt recovery | JSON media type. |
| P48 AI Editorial Assistant | Authorized source selection and provider proposal projection | JSON media type. |
| P49 Publishing House | Verified Factory handoff and draft reconciliation | JSON media type. |
| P50 Agent Control Center | Assignment access, approval evidence and Automation projection | JSON media type. |

## Compatibility and measurements

The 23 changed package ZIPs were rebuilt. Total pinned plugin ZIP bytes changed from 1,088,889 to 1,091,426. Existing configuration schemas, CLI commands, public output shapes, runtime dependencies and version pins were retained. The new strict Redirect Manager filters and invalid settings diagnostics correct previously ambiguous responses. No database migration is required.

Reviewed input and output bounds, authentication and projection, request decoding, workflow state, pagination, browser request ordering, cross-package receipts, builds and release evidence. Package manifests, operator CLI and API discovery provide compact credential-free identities. Native and archive fixtures cover application behavior. No new dependency, cross-repository code change or deletion was needed. Provider workflows use isolated fixtures.

## Verification

Baseline command `node ecosystem/scripts/verify-plugin-archives.mjs --details` passed 347 tests. The new configuration, pagination and media-type repros failed on the baseline and were checked again after the repairs.

Verified implementation commits are `02ef9c7`, `15046ec` and `bcab1d7`. The integration test changes end at `dd76ed0`.

- Exact plugin archive verification passed 350 tests across all 50 packages. Strict certification matched all 90 artifact pins and certified all 99 missions.
- On Kujo 1.2.2, the installed-state suite passed all three cases, including all 50 healthy and malformed settings projections. The exact-archive Content Importer accepted mixed-case JSON, staged the native draft and reused the import receipt on replay.
- Chromium passed the Forms and Reviews final-page cases with a full 25-row page, the truncation notice and no next offset. The Popup scripted-clock fixture passed across a future start boundary and the authored delay.
- On Node 26.12.1, the 200-entry SEO fixture compared deep-equal reports with the earlier implementation. After three warmups per variant, 11 alternating samples run after the local test jobs had median wall times of 407 ms before and 120 ms after. The respective ranges were 309–523 ms and 81–282 ms. A second comparison under concurrent verification measured 1,752 ms before and 478 ms after. Both measurements use synthetic content and measure only the audit computation.

- The 30 exact native ZIP cases passed on Kujo 1.10.0. A final 55-case native and Chromium run on Kujo 1.2.2 installed all 50 plugins and verified tool discovery, scoped reports, and the pinned STDIO MCP bridge. A prior attempt timed out in the original per-plugin mutation loop and used an unsupported detail route to check one legacy fixture. The final suite seeds the malformed configuration in one fixture update and verifies the legacy configuration against the stored row.
- The complete local CMS release gate passed, including recovery and performance budgets. The digest-checked local catalog also built.

- The first hosted component job passed 260 composition cases and the core job passed. Its Donations native smoke test reached a healthy HTTP service before an authenticated CMS route was available. The fixture had released its CMS port reservation before binding its own connector. It now holds the reservation until the connector selects a different port, waits for authenticated CMS readiness and prints the failing route and status if a request fails. The rebuilt Donations ZIP passed the same native test on Kujo 1.2.2. [Initial hosted verification](https://github.com/kujolang/cms/actions/runs/49142792512)

The final packaged test fixture is in `71f2b18`. The rebuilt candidate passed all 350 archive tests again, and all 30 exact ZIP runtime cases passed on the pinned Kujo 1.2.2 locally. Both hosted acceptance jobs passed at `3f7fedf`, including the Donations runtime fixture. [Final hosted verification](https://github.com/kujolang/cms/actions/runs/49144398699)
