# CMS plugin state, retry and evidence sweep

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`, baseline `cef17b0a5ab0fa616ba04cd5ec9778f7b3040e67`. This pass reviewed each expansion plugin in mission order. It focused on asset references, request continuation, retry acknowledgements, private history, and truthful report limits. The previous pass focused on native fixture reliability and document repair.

## Corrections

| Plugin | Failure | Corrected behavior |
|---|---|---|
| Page Builder | An upstream read or save receipt could identify a different draft. | The editor verifies the CMS entry ID before showing a draft, sending a write, or accepting a compose receipt. |
| Content Templates | Draft preparation silently skipped gaps in a section array supplied through the JavaScript API. | Missing sections produce the same validation error as explicit invalid sections. |
| Media Manager | Usage reports omitted asset links on buttons and feature actions, quotation citations, and video captions. Its depth cutoff also skipped assets in valid accordion layouts. | Inspect the rendered URL slots in those block types through the full supported nesting depth. Ignore unrelated values with similar names. |
| Forms Builder | A repeated notification request received HTTP 409 with an accepted body while delivery was already running. | Return the same HTTP 202 acknowledgement with a single in-flight receiver call. |
| Bookings | A retention response at the redaction limit hid additional eligible reservations. | Report `more_available` while retaining a 100-row batch. Stabilize tied reservation times and use one redaction timestamp per batch. |
| Events | Attendees could read only their 100 newest registrations. | The existing authenticated endpoint accepts page parameters and returns continuation for the current user. Equal-time registrations sort by ID. |
| CRM | A retention response at the deletion limit hid additional unassigned contacts. | Report `more_available` and delete a maximum of 100 eligible contacts per apply. The lookahead row, owned contacts and recent contacts remain available. |
| Privacy Manager | Exports exactly at the consent or request cap appeared incomplete, and sparse grant lists could store a null purpose through the JavaScript API. | Count one lookahead record at each cap and mark truncation when records are omitted. Reject missing grant items before writing consent. |

## Individual review

| Mission | Implementation and boundary checked | Change |
|---|---|---|
| P01 Content Blocks | `blocks.mjs` validates the portable document before semantic rendering. Checked URL slots emitted by feature actions, quotations and video blocks against the media inventory. | Corrected the Media Manager consumer. |
| P02 Page Builder | `pages.mjs` derives the draft token from entry content and checks the CMS before and after compose. | Require a matching draft ID at each boundary. |
| P03 Custom Fields | `cms.mjs` verifies related entry type and publication evidence before saving a public-facing relationship. | — |
| P04 Content Models | `models.mjs` bounds compatibility assessment and validates the receipt from the preview-only migration endpoint. | — |
| P05 Editorial Workflow | `workflow.mjs` compares the current CMS schedule against the approved operation before marking publication complete. | — |
| P06 Content Templates | `templates.mjs` validates section records before expansion. `cms.mjs` reports reuse when authored drafts already exist. | Reject missing section items. |
| P07 Media Manager | `server.mjs` bounds usage review. `media.mjs` matches canonical references in portable layouts and typed fields. | Recognize the overlooked URL slots through maximum nesting. |
| P08 Redirect Manager | `frontend.mjs` limits fallback redirects to GET or HEAD misses and checks normalized targets. | — |
| P09 Localization | `locales.mjs` validates fallback chains and projects indexable alternates separately from menu fallback. | — |
| P10 Content Importer | `import.mjs` checks source receipts and stops apply on a conflicting winner while preserving earlier receipts. | — |
| P11 SEO Toolkit | `discovery.mjs` marks truncated navigation or sitemap evidence and handles unavailable dependencies. | — |
| P12 Schema Builder | `index.mjs` returns separate ready, invalid and missing outcomes. Public rendering respects publish state and noindex. | — |
| P13 Analytics | `server.mjs` validates the report range and marks the first retained day before breakdown calculations. | — |
| P14 Newsletter | `store.mjs` binds delivery completion to the active lease and expires older retry work. | — |
| P15 Forms Builder | `server.mjs` reconciles manual retry acknowledgement with the pending delivery map. | Acknowledge already accepted work. |
| P16 Popup Builder | `client.mjs` checks eligibility before opening and again after the promotion refresh. | — |
| P17 Social Publisher | `service.mjs` shares an active dispatch and preserves reviewed source revision checks before state transitions. | — |
| P18 Search | `frontend.mjs` forwards supported search filters and surfaces connector failures to callers. | — |
| P19 Campaign Manager | `analytics.mjs` checks the scope, numeric totals and retained dates when comparing daily reports. | — |
| P20 Reviews & Testimonials | `server.mjs` verifies the collection proof and separates authorized moderation history from public review delivery. | — |
| P21 Commerce | `orders.mjs` binds a checkout retry to buyer and cart contents and evaluates expiry before returning the order. | — |
| P22 Payments | `recurring.mjs` compares recurring invoice receipt fields before retrying connector delivery. | — |
| P23 Memberships | `memberships.mjs` resolves current tiers from active grants independently of the informational history sample. | — |
| P24 Subscriptions | `service.mjs` serializes reconcile work and bounds the retry window for unconfirmed checkout creation. | — |
| P25 Digital Downloads | `claims.mjs` distinguishes unused and expired claims from verified deliveries while enforcing paid scope. | — |
| P26 Discounts & Coupons | `discounts.mjs` binds replay to the original order fingerprint and optional coupon version. | — |
| P27 Shipping | `fulfillment.mjs` requires a versioned one-step transition and requires tracking to move to shipped. | — |
| P28 Taxes | `records.mjs` groups totals by currency and returns explicit continuation for transaction history. | — |
| P29 Donations | `store.mjs` rejects a verified receipt previously recorded for a different contribution. | — |
| P30 Affiliate Manager | `attribution.mjs` bounds settlement filters and records the next offset for the matched reporting slice. | — |
| P31 Bookings | `store.mjs` redacts only the selected historical batch and preserves operational reservation rows. | Report a remaining batch and stabilize selection. |
| P32 Events | `events.mjs` projects owner history without internal identity or attendance-operator fields. `server.mjs` authenticates before reading it. | Add owner-scoped paging and indexed order. |
| P33 Directories | `index.mjs` checks listing projection and applies term, text and field predicates before computing the result count. | — |
| P34 CRM | `crm.mjs` removes aged unassigned records and retains intake tombstones. | Report when another eligible batch remains. |
| P35 Lead Manager | `leads.mjs` shares an in-flight CRM delivery and records a durable contact receipt for replay. | — |
| P36 Learning Management | `learning.mjs` ties completion to the current lesson version and counts only qualifying attempts. | — |
| P37 Community | `community.mjs` verifies the target version and action before mutating moderation state. | — |
| P38 Comments | `comments.mjs` checks the parent and approved ancestry in the same entry before accepting a reply. | — |
| P39 Job Board | `jobs.mjs` starts application validation by requiring the current notice and explicit consent. | — |
| P40 Client Portal | `files.mjs` verifies downloaded bytes against the stored digest after scoped authorization. | — |
| P41 Backup & Restore | `cli.mjs` checks the physical destination when restoring and uses a new file outside the backup directory. | — |
| P42 Security Center | `review.mjs` projects only approved role data and carries evidence scope and availability into alerts. | — |
| P43 Performance | `measure.mjs` caps collection and releases the reader after attempting cancellation. | — |
| P44 Accessibility | `index.mjs` reconciles review state only for unique matching report entries. | — |
| P45 Privacy Manager | `privacy.mjs` checks export ownership and caps each history independently. | Flag actual overflow and reject incomplete grant lists. |
| P46 Activity Log | `audit.mjs` rejects conflicting cursors and distinguishes forward checkpoints from backward continuation. | — |
| P47 Automation | `store.mjs` uses claim-bound completion and exposes independently pageable run history. | — |
| P48 AI Editorial Assistant | `proposals.mjs` caps generated citations and checks evidence identity before projecting the review. | — |
| P49 Publishing House | `handoffs.mjs` checks replayed receipt identity and rejects inconsistent inventory pagination. | — |
| P50 Agent Control Center | `evidence.mjs` reads only assignment-scoped receipts and marks unreadable evidence unavailable. | — |

## Verification

All 50 plugin versions remain at 1.0.0. Eight packages were rebuilt and their detached artifact receipts updated. Events adds a SQLite index on existing columns. Bookings and CRM keep the existing response shape when the batch is exhaustive. The Events history endpoint preserves its existing shape for an unfiltered, exhaustive default page.

The starting artifact gate passed 356 tests across all 50 plugin ZIPs. Regressions reproduced ten failures on preceding source or pinned ZIPs. An additional case verifies existing behavior when requests exceed the export cap. The updated source suites for the eight changed packages passed all 72 tests. Strict candidate checks certified 99 missions and matched all 90 artifact pins.

- The extracted candidate ZIP suites passed 367 tests across all 50 plugins. The ZIP total increased from 1,095,129 to 1,098,192 bytes.
- The all-plugin installation and reporting test passed with the portable STDIO MCP bridge, including report discovery and invocation through the CMS.
- Implementation commits are `0ada982`, `c40bfa3`, and `66aef82`.
- Hosted acceptance passed both jobs at `66aef827161334a0e6191fcaefc4ff1b55af8ab9`. The exact ZIP gate passed 367 tests, native runtime verification passed all 30 cases, and compatibility and composition passed 260 cases with two optional retained Factory cases skipped. The native core release gate also passed. [Hosted verification](https://github.com/kujolang/cms/actions/runs/49157105901)
