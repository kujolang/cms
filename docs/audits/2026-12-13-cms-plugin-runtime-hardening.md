# CMS plugin runtime hardening

Baseline `cd8cb18` on `codex/cms-extension-ecosystem` passed 340 tests from the 50 pinned plugin ZIPs. This sweep checks each expansion plugin at the runtime boundaries used by its own operator or public workflow. All 50 changed and were rebuilt at candidate version 1.0.0.

The baseline failed the new cancellation regression in all 31 package-local JSON clients. A stream cleanup failure replaced a known upstream status, such as 409, with a transport failure. Each client now returns the status and releases the body independently. Identity responses known to exceed an existing byte limit are discarded before the reader pulls a chunk. Compressed responses still count decoded bytes. Independently implemented clients preserve their own upstream error and retry mappings when discarding a body.

The Page Builder had a single write lock for the process and an editor request limit below what its block validator accepted. It now locks writes by draft ID, retains the CMS revision guard and admits the full character budget for UTF-8 block documents. Its bounded save envelope allows three bytes per UTF-16 code unit plus 1 KiB for save fields. Forms and Reviews cancel their workspace requests on lock and dismiss stale responses. Agent Control Center identifies each workspace open by its own request scope, including when a user reuses the same bearer. Client Portal rejects invalid UTF-8 before committing browser messages. Content Blocks, Forms, Popups and Schema Builder require records for authored object inputs. Backup inventory classifies invalid UTF-8 receipts as a format error. Accessibility flags names made exclusively from hidden descendant content and honors explicitly referenced hidden labels.

## Package review ledger

For rows using the package-local JSON client, the new shared regression checks that exact package's implementation. The exact ZIP suite exercises the package-specific workflow identified in the middle column.

| Plugin | Workflow reviewed | Change |
|---|---|---|
| P01 Content Blocks | Semantic output and portable page and block style data | Reject dates and maps used as style records, keep null-prototype records serializable. |
| P02 Page Builder | Draft compose, revision guards and two simultaneous editors | Scope write locks to draft ID, support the full UTF-8 document budget and preserve CMS response status. |
| P03 Custom Fields | Scheduled relationships and authored field validation | Bound CMS responses early and preserve conflict status. |
| P04 Content Models | Saved schema validity and existing value compatibility in previews | Preserve CMS failure status and cap schema inventory reads. |
| P05 Editorial Workflow | Reviewer-scoped reopening and scheduled-entry checks | Preserve CMS transition failures and bound response bodies. |
| P06 Content Templates | Template inventory and idempotent reuse | Bound content directory replies and preserve existing-entry conflicts. |
| P07 Media Manager | Private collections, versioned operations and media references | Preserve CMS status and cap identity-encoded replies. |
| P08 Redirect Manager | Byte-exact CSV export and the public 404 fallback | Count decoded export bytes with content encoding and isolate discard of an upstream error body. |
| P09 Localization | Language switching, noindex and sitemap projection | Preserve CMS response status and bound localized-entry replies. |
| P10 Content Importer | Ordered preview reads and dialect validation | Reject known-oversize CMS bodies before reading and preserve result status. |
| P11 SEO Toolkit | Public navigation, route discovery and canonical audits | Preserve failed source status and the size or decode error when discovery cleanup also fails. |
| P12 Schema Builder | Nested author and other JSON-LD records | Reject class instances at their field path and accept ordinary and null-prototype records. |
| P13 Analytics | Operator reports and retained custom dimensions | Preserve the report upstream status and bound response bytes. |
| P14 Newsletter | Provider acceptance, rejection and retry classification | Preserve terminal provider rejection when body cleanup fails and bound CMS reads. |
| P15 Forms Builder | Form design, stored revisions and the moderation inbox | Prevent a locked workspace from reopening on a delayed reply and reject malformed presentation records. |
| P16 Popup Builder | Campaign eligibility, style presets and active catalog check | Reject malformed appearance values and release discarded CMS replies independently. |
| P17 Social Publisher | CMS content reads, Bluesky sending and reconciliation | Preserve provider dispatch outcomes and CMS failure status during cleanup. |
| P18 Search | Public query results, language-aware search and metrics fallback | Contain upstream reply sizes and preserve failed companion status. |
| P19 Campaign Manager | Joined Analytics attribution and incomplete coverage | Bound decoded Analytics replies and preserve known statuses. |
| P20 Reviews & Testimonials | Verification outcomes, collection editing and moderation | Preserve rejected verification and prevent delayed requests from reopening a locked workspace. |
| P21 Commerce | Buyer order history, price quoting and hold handling | Preserve pricing and CMS response status when discarding reply bodies. |
| P22 Payments | Checkout and refund receipt identity and dispatch | Preserve known adapter and Stripe failure outcomes during cleanup. |
| P23 Memberships | Subscription-scoped entitlements and legacy resource listings | Preserve CMS and companion reply status and keep byte limits. |
| P24 Subscriptions | Stripe checkout reconciliation and work admission | Keep Stripe and companion status separate from body cleanup. |
| P25 Digital Downloads | Entitlement checks, refunds and delivery history | Preserve the denied entitlement decision while discarding the response. |
| P26 Discounts & Coupons | Versioned quotes and redemption replay | Preserve quota, conflict and failed-response statuses at the JSON boundary. |
| P27 Shipping | Filtered fulfillment queues and quote state | Release discarded companion bodies without replacing upstream status. |
| P28 Taxes | Currency aggregation, history and optional Stripe adapter | Preserve provider failure semantics and bound JSON response handling. |
| P29 Donations | Campaign and reconciliation ledgers | Preserve the CMS identity decision when discarding failed responses. |
| P30 Affiliate Manager | Payout scoping and settlement evidence | Preserve status and limit reply sizes at commerce and CMS reads. |
| P31 Bookings | Staff shifts and filtered workload | Bound external JSON replies and preserve operation status. |
| P32 Events | Historical registration evidence and host roster pagination | Bound companion response bytes and preserve status. |
| P33 Directories | Paginated listing intake and bounded search inventory | Preserve CMS status and the declared response-limit failure through cleanup. |
| P34 CRM | Owner-scoped contacts, filters and retention | Contain upstream read size and retain authorization and conflict status. |
| P35 Lead Manager | Follow-up queues and shared intake retries | Preserve CRM response status and bound connector replies. |
| P36 Learning Management | Assignment revisions and attempt history | Preserve CMS or companion status and the decoded ceiling. |
| P37 Community | Private group discussion and moderation scope | Preserve upstream denial while releasing its response. |
| P38 Comments | Approved ancestry and moderation queues | Preserve failed entry/connector status and bound accepted JSON. |
| P39 Job Board | Current applicant consent and versioned workflow | Preserve refused/conflicting responses and keep decoded limits. |
| P40 Client Portal | Assigned projects, browser messages and private attachment responses | Reject malformed form bytes before storage and preserve operation or download response status during cleanup. |
| P41 Backup & Restore | Receipt diagnostics and explicit no-overwrite recovery | Report invalid UTF-8 as `receipt_format` in verification and inventory checks. |
| P42 Security Center | Authenticated and public probes and activity access | Preserve known probe failure status even if cleanup fails. |
| P43 Performance | Measurement bounds, unit-preserving comparisons and catalog activation | Retain decoded response limits and preserve activation status while releasing unread bodies. |
| P44 Accessibility | Control names, hidden content and stable review evidence | Exclude hidden descendants from implicit names and keep directly referenced labels. |
| P45 Privacy Manager | Scoped requests, summaries and retention preview | Preserve known denial status and cap companion body reads. |
| P46 Activity Log | Filtered event pages and field projection | Preserve access and upstream filter results and bound response bytes. |
| P47 Automation | Native execution and lease/receipt recovery | Preserve CMS error status used for execution and approval decisions. |
| P48 AI Editorial Assistant | Provider proposals and bounded source evidence | Preserve configured provider unavailability through cleanup and bound the CMS client response. |
| P49 Publishing House | Handoff deduplication, CMS drafts and catalog bounds | Preserve draft and catalog statuses and enforce the decoded byte ceiling. |
| P50 Agent Control Center | CMS assignment access, scoped approvals and Automation receipts | Abort closed workspace requests and isolate subsequent opens, preserve CMS failure status. |

## Verification

Changes are in `d9348aa`, `e3d16ce`, `b5008ce`, `dc94edc` `e804d92` and `4d857b1`. The last commit guards worker temporary output against inherited cleanup.

| Check | Result |
|---|---|
| `node ecosystem/scripts/verify-plugin-archives.mjs --details` | 347 tests passed across 50 pinned ZIPs, up from 340 at baseline. |
| `node --test ecosystem/scripts/verify-plugin-http{,-lifecycle}.test.mjs` | 35 passed, including helper parity, each client's limit and cancellation behavior, and decoded gzip size. |
| `node --test --test-concurrency=2 ecosystem/scripts/verify-native-packages.mjs` | 30 exact ZIP runtime tests passed. The Client Portal also passed a separate run with `PORTAL_RUN_BROWSER=1`. |
| Page Builder, Forms, Reviews, Popup and Accessibility | Chromium checked draft editing and styling under site isolation, workspace locking during delayed replies, popup activation, and name calculation for hidden text. The Forms and Reviews browser cases both reproduced the workspace reopen on `cd8cb18`. The native Page Builder case saved a Unicode composition above 128 KiB and rejected a request above its new bound. |
| `node ecosystem/scripts/certify.mjs --summary` and the local catalog build | 99 mission records certified, all 90 artifact pins matched, and the plugin and blueprint catalog built. |
| `bash scripts/run-release-gate.sh` | Full core release gate passed on Kujo 1.10.0, including the concurrent worker fixture and performance budgets. |
| Ecosystem composition, deployment, and compatibility on Kujo 1.2.2 | 259 cases passed. The two optional retained Factory cases both passed in a separate run with the approved fixture. All 50 plugin ZIPs were installed and their tool discovery and private reporting were exercised, including the pinned MCP bridge. |
| Hosted CMS expansion acceptance at `4d857b1` | Both component and core jobs passed. [Hosted verification](https://github.com/kujolang/cms/actions/runs/49139100036) |

The prior hosted run at `cd8cb18` exposed drift in the Campaign Manager HTTP helper and a Page Builder test that assumed the preview shared the parent debugger session. Campaign Manager still requests connection closure at its two call sites and its packaged helper matches the other 30. The browser proof now handles sandboxed previews with their own debugger session. The earlier hosted core run stopped at a worker exit without printing its output. After the fixture was changed to wait for both workers and print both logs on failure, Linux exposed the missing output file. An early-exiting helper could execute the parent cleanup before setting its own trap. Cleanup now verifies that it is running at the worker's shell depth. The new regression reproduces deletion before the guard and passes after it. [Hosted baseline](https://github.com/kujolang/cms/actions/runs/49136773086) · [Hosted diagnostic run](https://github.com/kujolang/cms/actions/runs/49138705829)

The 50 pinned ZIPs total 1,088,889 bytes, up 11,316 bytes from 1,077,573. Runtime and browser tests use local fixtures. External provider accounts and production deployments are outside this verification.
