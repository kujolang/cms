# CMS plugin state, retry and evidence sweep

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`, baseline `cef17b0a5ab0fa616ba04cd5ec9778f7b3040e67`. This pass reviewed each expansion plugin in mission order. It focused on asset references, request continuation, retry acknowledgements, private history, and truthful report limits. The previous pass focused on native fixture reliability and document repair.

## Corrections

| Plugin | Failure | Corrected behavior |
|---|---|---|
| Page Builder | An upstream read or save receipt could identify a different draft. | The editor verifies the CMS entry ID before showing a draft, sending a write, or accepting a compose receipt. |
| Content Templates | Draft preparation silently skipped gaps in a section array supplied through the JavaScript API. | Missing sections produce the same validation error as explicit invalid sections. |
| Media Manager | Usage reports omitted asset links on buttons and feature actions, quotation citations, and video captions. | Inspect the rendered URL slots in those block types, including nested blocks. Ignore unrelated values with similar names. |
| Forms Builder | A repeated notification request received HTTP 409 with an accepted body while delivery was already running. | Return the same HTTP 202 acknowledgement with a single in-flight receiver call. |
| Bookings | A retention response at the redaction limit hid additional eligible reservations. | Report `more_available` while retaining a 100-row batch. Stabilize tied reservation times and use one redaction timestamp per batch. |
| Events | Attendees could read only their 100 newest registrations. | The existing authenticated endpoint accepts page parameters and returns continuation for the current user. Equal-time registrations sort by ID. |
| CRM | A retention response at the deletion limit hid additional unassigned contacts. | Report `more_available` and delete a maximum of 100 eligible contacts per apply. The lookahead row, owned contacts and recent contacts remain available. |
| Privacy Manager | Exports exactly at the consent or request cap appeared incomplete, and sparse grant lists could store a null purpose through the JavaScript API. | Count one lookahead record at each cap and mark truncation when records are omitted. Reject missing grant items before writing consent. |

## Individual review

| Mission | Implementation and boundary checked | Disposition |
|---|---|---|
| P01 Content Blocks | `blocks.mjs` validates the portable document before semantic rendering. Checked URL slots emitted by feature actions, quotations and video blocks against the media inventory. | Corrected the Media Manager consumer. |
| P02 Page Builder | `pages.mjs` derives the draft token from entry content and checks the CMS before and after compose. | Require a matching draft ID at each boundary. |
| P03 Custom Fields | `cms.mjs` verifies related entry type and publication evidence before saving a public-facing relationship. | Existing guard covers this path. |
| P04 Content Models | `models.mjs` bounds compatibility assessment and validates the receipt from the preview-only migration endpoint. | Existing guard covers this path. |
| P05 Editorial Workflow | `workflow.mjs` compares the current CMS schedule against the approved operation before marking publication complete. | Existing guard covers this path. |
| P06 Content Templates | `templates.mjs` validates section records before expansion. `cms.mjs` reports reuse when authored drafts already exist. | Reject missing section items. |
| P07 Media Manager | `server.mjs` bounds usage review. `media.mjs` matches canonical references in portable layouts and typed fields. | Recognize the overlooked URL slots. |
| P08 Redirect Manager | `frontend.mjs` limits fallback redirects to GET or HEAD misses and checks normalized targets. | Existing guard covers this path. |
| P09 Localization | `locales.mjs` validates fallback chains and projects indexable alternates separately from menu fallback. | Existing guard covers this path. |
| P10 Content Importer | `import.mjs` checks source receipts and stops apply on a conflicting winner while preserving earlier receipts. | Existing guard covers this path. |
| P11 SEO Toolkit | `discovery.mjs` marks truncated navigation or sitemap evidence and handles unavailable dependencies. | Existing guard covers this path. |
| P12 Schema Builder | `index.mjs` returns separate ready, invalid and missing outcomes. Public rendering respects publish state and noindex. | Existing guard covers this path. |
| P13 Analytics | `server.mjs` validates the report range and marks the first retained day before breakdown calculations. | Existing guard covers this path. |
| P14 Newsletter | `store.mjs` binds delivery completion to the active lease and expires older retry work. | Existing guard covers this path. |
| P15 Forms Builder | `server.mjs` reconciles manual retry acknowledgement with the pending delivery map. | Acknowledge already accepted work. |
| P16 Popup Builder | `client.mjs` checks eligibility before opening and again after the promotion refresh. | Existing guard covers this path. |
| P17 Social Publisher | `service.mjs` shares an active dispatch and preserves reviewed source revision checks before state transitions. | Existing guard covers this path. |
| P18 Search | `frontend.mjs` forwards supported search filters and surfaces connector failures to callers. | Existing guard covers this path. |
| P19 Campaign Manager | `analytics.mjs` checks the scope, numeric totals and retained dates when comparing daily reports. | Existing guard covers this path. |
| P20 Reviews & Testimonials | `server.mjs` verifies the collection proof and separates authorized moderation history from public review delivery. | Existing guard covers this path. |
| P21 Commerce | `orders.mjs` binds a checkout retry to buyer and cart contents and evaluates expiry before returning the order. | Existing guard covers this path. |
| P22 Payments | `recurring.mjs` compares recurring invoice receipt fields before retrying connector delivery. | Existing guard covers this path. |
| P23 Memberships | `memberships.mjs` resolves current tiers from active grants independently of the informational history sample. | Existing guard covers this path. |
| P24 Subscriptions | `service.mjs` serializes reconcile work and bounds the retry window for unconfirmed checkout creation. | Existing guard covers this path. |
| P25 Digital Downloads | `claims.mjs` distinguishes unused and expired claims from verified deliveries while enforcing paid scope. | Existing guard covers this path. |
| P26 Discounts & Coupons | `discounts.mjs` binds replay to the original order fingerprint and optional coupon version. | Existing guard covers this path. |
| P27 Shipping | `fulfillment.mjs` requires a versioned one-step transition and requires tracking to move to shipped. | Existing guard covers this path. |
| P28 Taxes | `records.mjs` groups totals by currency and returns explicit continuation for transaction history. | Existing guard covers this path. |
| P29 Donations | `store.mjs` rejects a verified receipt previously recorded for a different contribution. | Existing guard covers this path. |
| P30 Affiliate Manager | `attribution.mjs` bounds settlement filters and records the next offset for the matched reporting slice. | Existing guard covers this path. |
| P31 Bookings | `store.mjs` redacts only the selected historical batch and preserves operational reservation rows. | Report a remaining batch and stabilize selection. |
| P32 Events | `events.mjs` projects owner history without internal identity or attendance-operator fields. `server.mjs` authenticates before reading it. | Add owner-scoped paging and indexed order. |
| P33 Directories | `index.mjs` checks listing projection and applies term, text and field predicates before computing the result count. | Existing guard covers this path. |
| P34 CRM | `crm.mjs` removes aged unassigned records and retains intake tombstones. | Report when another eligible batch remains. |
| P35 Lead Manager | `leads.mjs` shares an in-flight CRM delivery and records a durable contact receipt for replay. | Existing guard covers this path. |
| P36 Learning Management | `learning.mjs` ties completion to the current lesson version and counts only qualifying attempts. | Existing guard covers this path. |
| P37 Community | `community.mjs` verifies the target version and action before mutating moderation state. | Existing guard covers this path. |
| P38 Comments | `comments.mjs` checks the parent and approved ancestry in the same entry before accepting a reply. | Existing guard covers this path. |
| P39 Job Board | `jobs.mjs` starts application validation by requiring the current notice and explicit consent. | Existing guard covers this path. |
| P40 Client Portal | `files.mjs` verifies downloaded bytes against the stored digest after scoped authorization. | Existing guard covers this path. |
| P41 Backup & Restore | `cli.mjs` checks the physical destination when restoring and uses a new file outside the backup directory. | Existing guard covers this path. |
| P42 Security Center | `review.mjs` projects only approved role data and carries evidence scope and availability into alerts. | Existing guard covers this path. |
| P43 Performance | `measure.mjs` caps collection and releases the reader after attempting cancellation. | Existing guard covers this path. |
| P44 Accessibility | `index.mjs` reconciles review state only for unique matching report entries. | Existing guard covers this path. |
| P45 Privacy Manager | `privacy.mjs` checks export ownership and caps each history independently. | Flag actual overflow and reject incomplete grant lists. |
| P46 Activity Log | `audit.mjs` rejects conflicting cursors and distinguishes forward checkpoints from backward continuation. | Existing guard covers this path. |
| P47 Automation | `store.mjs` uses claim-bound completion and exposes independently pageable run history. | Existing guard covers this path. |
| P48 AI Editorial Assistant | `proposals.mjs` caps generated citations and checks evidence identity before projecting the review. | Existing guard covers this path. |
| P49 Publishing House | `handoffs.mjs` checks replayed receipt identity and rejects inconsistent inventory pagination. | Existing guard covers this path. |
| P50 Agent Control Center | `evidence.mjs` reads only assignment-scoped receipts and marks unreadable evidence unavailable. | Existing guard covers this path. |

## Verification

All 50 plugin versions remain at 1.0.0. Eight packages were rebuilt and their detached artifact receipts updated. Events adds a SQLite index on existing columns. Bookings and CRM keep the existing response shape when the batch is exhaustive. The Events history endpoint preserves its existing shape for an unfiltered, exhaustive default page.

The starting artifact gate passed 356 tests across all 50 plugin ZIPs. Applying the new tests to the eight pinned starting ZIPs reproduced nine failures. The tenth new case covers existing overflow behavior. The updated source suites for the eight changed packages passed all 71 tests. Strict candidate checks certified 99 missions and matched all 90 artifact pins.

- The extracted candidate ZIP suites passed 366 tests across all 50 plugins. The ZIP total increased from 1,095,129 to 1,097,992 bytes.
- Implementation commits are `0ada982` and `c40bfa3`.
