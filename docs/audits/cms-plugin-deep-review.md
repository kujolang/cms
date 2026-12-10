# CMS plugin deep review

Starting commit `2a60a9789e0dbd3defa94bbd0aac1d8c2c391795` on `codex/cms-extension-ecosystem`. The baseline passed 198 exact-package tests and qualified 99 missions with 90 archives. The implementation ends at `7d3f7e04f29146c7d4622cba43a8d6a25cb62566`.

This pass implemented **262 distinct improvements across all 50 plugins**. Each row identifies the prior limitation and the test or fixture covering the change. Each plugin section links its implementation and exact candidate receipt.

## Review method

The workstreams examined browser, API and terminal entry points, permissions and data projections, input and response bounds, persisted state and retries, revision checks, pagination, error handling, operator guidance, package contents and native CMS compatibility. Changes preserve existing private scopes and candidate versions. External-provider cases use local fixtures. The [product assessment](cms-plugin-product-readiness.md) records the broader deployment scope.

## Verification

- Passed all 50 exact-archive suites and 279 cases. Each extracted candidate matched its detached SHA-256 receipt, and changed implementation and proof files matched the archived bytes. Reproduce with `npm test` in each verified extraction.
- Strict and artifact-only certification each passed for all 99 mission records and 90 archives. Run `node ecosystem/scripts/certify.mjs --summary` and `node ecosystem/scripts/certify.mjs --artifact-check --summary` from the built repository.
- Both [hosted acceptance jobs](https://github.com/kujolang/cms/actions/runs/48622619352) passed at `e262757ce967ef6fe46c9c913c2e27939000266f`, including 117 component and composition cases and 30 exact native package cases.
- Shared HTTP parity, the live 50-package CLI/API/MCP scenario, and three native Studio workspace cases passed with the refreshed packages. The final Reviews and Content Models candidates passed the focused Chromium flows.
- Performance findings concern reporting behavior and measurement coverage. This pass uses functional tests for those behaviors and measures no runtime or resource savings.

## Findings and implemented improvements

### P01 Content Blocks

[src/blocks.mjs](../../ecosystem/packages/content-blocks/src/blocks.mjs). [Candidate receipt](../../ecosystem/evidence/content-blocks.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Render semantic ordered and unordered lists | Authors can represent procedures and item groups without flattening them into paragraphs | [test/blocks.test.mjs](../../ecosystem/packages/content-blocks/test/blocks.test.mjs) · renders semantic ordered and unordered lists and escapes their items (implementation: src/blocks.mjs) |
| Reserve image dimensions using a validated width and height pair | Images can reserve layout space before loading | [test/blocks.test.mjs](../../ecosystem/packages/content-blocks/test/blocks.test.mjs) · validates image dimensions together and reserves layout on render (implementation: src/blocks.mjs) |
| Label captions in the authored language | A French or other non-English track receives its actual label and language | [test/blocks.test.mjs](../../ecosystem/packages/content-blocks/test/blocks.test.mjs) · video can label non-English captions without changing existing English defaults (implementation: src/blocks.mjs) |
| Render a safe quotation citation | Authors can link an approved source without accepting unsafe URLs | [test/blocks.test.mjs](../../ecosystem/packages/content-blocks/test/blocks.test.mjs) · quotation can carry a validated citation URL (implementation: src/blocks.mjs) |
| Allow feature headings to follow document hierarchy | Nested feature sections can use the heading level appropriate to their context | [test/blocks.test.mjs](../../ecosystem/packages/content-blocks/test/blocks.test.mjs) · feature headings honor an authored level beside plain section headings (implementation: src/blocks.mjs) |

### P02 Page Builder

[public/blocks.mjs](../../ecosystem/packages/page-builder/public/blocks.mjs), [src/pages.mjs](../../ecosystem/packages/page-builder/src/pages.mjs). [Candidate receipt](../../ecosystem/evidence/page-builder.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Invalidate open-draft tokens on same-timestamp content edits | Prose changes by another editor become visible to draft composition | [test/pages.test.mjs](../../ecosystem/packages/page-builder/test/pages.test.mjs) · same-timestamp prose edits invalidate the opened draft token (implementation: src/pages.mjs) |
| Supply the guarded compose checksum to native CMS | A write that races after the initial read also faces the native precondition | [test/pages.test.mjs](../../ecosystem/packages/page-builder/test/pages.test.mjs) · write supplies the native content guard so changing state after validation can reject the commit (implementation: src/pages.mjs) |
| Treat reordered JSON keys as an unchanged composition | Equivalent properties do not generate duplicate revisions | [test/pages.test.mjs](../../ecosystem/packages/page-builder/test/pages.test.mjs) · JSON member order does not create a new composition revision (implementation: src/pages.mjs) |
| Preserve sibling layout metadata | Editing layout no longer overwrites other stored Page Builder settings | [test/pages.test.mjs](../../ecosystem/packages/page-builder/test/pages.test.mjs) · composition maintains sibling page-builder settings when editing layout (implementation: src/pages.mjs) |
| Surface repairable metadata parse conflicts | Operators receive a specific error and original malformed metadata remains intact | [test/pages.test.mjs](../../ecosystem/packages/page-builder/test/pages.test.mjs) · malformed root metadata yields a repair conflict without overwriting it (implementation: src/pages.mjs) |

### P03 Custom Fields

[src/fields.mjs](../../ecosystem/packages/custom-fields/src/fields.mjs). [Candidate receipt](../../ecosystem/evidence/custom-fields.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Support opt-in trimming before length validation | Structured records can normalize accidental spaces without changing older schemas | [test/fields.test.mjs](../../ecosystem/packages/custom-fields/test/fields.test.mjs) · opt-in text trimming occurs before length validation (implementation: src/fields.mjs) |
| Enforce whole safe integers when configured | Fields such as counts reject fractions or unrepresentable integers | [test/fields.test.mjs](../../ecosystem/packages/custom-fields/test/fields.test.mjs) · numeric integer constraints reject fractions and unsafe integers (implementation: src/fields.mjs) |
| Enforce inclusive calendar bounds | An event or inventory listing can exclude days outside its reviewed period | [test/fields.test.mjs](../../ecosystem/packages/custom-fields/test/fields.test.mjs) · date bounds validate calendar days and enforce inclusive date ranges (implementation: src/fields.mjs) |
| Support nonempty option groups | Grouped optional values can still require a selection while retaining false values | [test/fields.test.mjs](../../ecosystem/packages/custom-fields/test/fields.test.mjs) · a configured option group requires a child but accepts affirmative or negative values (implementation: src/fields.mjs) |
| Require unique repeater keys after normalization | Multi-row fields can detect duplicate records by an authored identity key | [test/fields.test.mjs](../../ecosystem/packages/custom-fields/test/fields.test.mjs) · repeated rows can require unique scalar keys after normalization (implementation: src/fields.mjs) |

### P04 Content Models

[public/editor.mjs](../../ecosystem/packages/content-models/public/editor.mjs), [src/fields.mjs](../../ecosystem/packages/content-models/src/fields.mjs), [src/models.mjs](../../ecosystem/packages/content-models/src/models.mjs), [src/server.mjs](../../ecosystem/packages/content-models/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/content-models.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Report added, removed and modified field names | Model operators can review the shape change before applying it | [test/models.test.mjs](../../ecosystem/packages/content-models/test/models.test.mjs) · model preview reports added, removed and changed fields (implementation: src/models.mjs) |
| Validate sample data against a draft model through a private API | Operators can test normalized values and field errors without touching entries | [test/models.test.mjs](../../ecosystem/packages/content-models/test/models.test.mjs) · example validation produces normalized values and paths without CMS reads (implementation: src/models.mjs) |
| Break down taxonomy impacts by publication status | Reviewers can identify whether removing an assignment affects published content | [test/models.test.mjs](../../ecosystem/packages/content-models/test/models.test.mjs) · removed taxonomy links are split by publication status (implementation: src/models.mjs) |
| Reject incompatible saved schema versions | An older editor no longer overwrites a model that uses another contract version | [test/models.test.mjs](../../ecosystem/packages/content-models/test/models.test.mjs) · an unknown saved schema is rejected before preview (implementation: src/models.mjs) |
| Block primitive legacy custom data during field removal | Removing descriptors cannot treat corrupt numbers as empty typed metadata | [test/models.test.mjs](../../ecosystem/packages/content-models/test/models.test.mjs) · removing all field descriptors still blocks corrupt primitive field values (implementation: src/models.mjs) |

### P05 Editorial Workflow

[src/server.mjs](../../ecosystem/packages/editorial-workflow/src/server.mjs), [src/workflow.mjs](../../ecosystem/packages/editorial-workflow/src/workflow.mjs). [Candidate receipt](../../ecosystem/evidence/editorial-workflow.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter assignment lists by stage | Writers and reviewers can isolate actionable queue states | [test/workflow.test.mjs](../../ecosystem/packages/editorial-workflow/test/workflow.test.mjs) · editorial lists support stage and role filters without relaxing assignment visibility (implementation: src/workflow.mjs) |
| Filter assignments by the caller's editorial role | Operators can separate writing from review work within existing visibility | [test/workflow.test.mjs](../../ecosystem/packages/editorial-workflow/test/workflow.test.mjs) · editorial lists support stage and role filters without relaxing assignment visibility (implementation: src/workflow.mjs) |
| Page the private notification inbox by event ID | A reviewer can retrieve older notifications beyond the initial batch | [test/workflow.test.mjs](../../ecosystem/packages/editorial-workflow/test/workflow.test.mjs) · inbox cursor returns older events for the current recipient only (implementation: src/workflow.mjs) |
| Filter the editorial calendar by publication stage | The calendar can isolate scheduled work or recorded publications | [test/workflow.test.mjs](../../ecosystem/packages/editorial-workflow/test/workflow.test.mjs) · calendar filters stage and verified queued state flags native schedule drift (implementation: src/workflow.mjs) |
| Flag changed native schedule times for review | A queued item no longer looks consistent after CMS reschedules it independently | [test/workflow.test.mjs](../../ecosystem/packages/editorial-workflow/test/workflow.test.mjs) · calendar filters stage and verified queued state flags native schedule drift (implementation: src/workflow.mjs) |

### P06 Content Templates

[src/templates.mjs](../../ecosystem/packages/content-templates/src/templates.mjs). [Candidate receipt](../../ecosystem/evidence/content-templates.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Set minimum and maximum integer input values | Template authors can enforce acceptable edition or count ranges | [test/templates.test.mjs](../../ecosystem/packages/content-templates/test/templates.test.mjs) · integer inputs enforce reviewed inclusive limits (implementation: src/templates.mjs) |
| Set per-input text length ranges | Authors can fit inputs to a template's title and layout | [test/templates.test.mjs](../../ecosystem/packages/content-templates/test/templates.test.mjs) · text inputs support template-specific length ranges (implementation: src/templates.mjs) |
| Accept a validated calendar date input | Templates can populate date fields without passing invalid calendar days | [test/templates.test.mjs](../../ecosystem/packages/content-templates/test/templates.test.mjs) · date inputs validate calendar dates and can become typed field defaults (implementation: src/templates.mjs) |
| Set heading levels in both rendered drafts and prose fallback | Template sections can preserve the intended accessible hierarchy | [test/templates.test.mjs](../../ecosystem/packages/content-templates/test/templates.test.mjs) · sections can declare an equivalent heading level in blocks and prose (implementation: src/templates.mjs) |
| Conditionally include sections using typed input equality | Reusable templates can omit sections that do not apply to a draft | [test/templates.test.mjs](../../ecosystem/packages/content-templates/test/templates.test.mjs) · typed conditional sections appear only on the matching input (implementation: src/templates.mjs) |

### P07 Media Manager

[src/collections.mjs](../../ecosystem/packages/media-manager/src/collections.mjs), [src/server.mjs](../../ecosystem/packages/media-manager/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/media-manager.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Read one private collection by key | An operator can access a collection without paging through the entire library | [test/media.test.mjs](../../ecosystem/packages/media-manager/test/media.test.mjs) · collection detail, rename, no-op, filtering and versioned removal preserve ownership and media references (implementation: src/collections.mjs) |
| Rename a collection without resubmitting membership | The rename flow preserves media ordering and uses the expected version | [test/media.test.mjs](../../ecosystem/packages/media-manager/test/media.test.mjs) · collection detail, rename, no-op, filtering and versioned removal preserve ownership and media references (implementation: src/collections.mjs) |
| Preserve versions for no-op collection saves | An identical update no longer invalidates a subsequent operator operation | [test/media.test.mjs](../../ecosystem/packages/media-manager/test/media.test.mjs) · collection detail, rename, no-op, filtering and versioned removal preserve ownership and media references (implementation: src/collections.mjs) |
| Filter collections by media ID with bounded pages | Operators can find which visible collections contain an asset | [test/media.test.mjs](../../ecosystem/packages/media-manager/test/media.test.mjs) · collection detail, rename, no-op, filtering and versioned removal preserve ownership and media references (implementation: src/collections.mjs) |
| Remove a collection at an explicitly checked version | Operators can retire obsolete groupings without deleting media | [test/media.test.mjs](../../ecosystem/packages/media-manager/test/media.test.mjs) · collection detail, rename, no-op, filtering and versioned removal preserve ownership and media references (implementation: src/collections.mjs) |

### P08 Redirect Manager

[src/server.mjs](../../ecosystem/packages/redirect-manager/src/server.mjs), [src/store.mjs](../../ecosystem/packages/redirect-manager/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/redirect-manager.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Bind CSV reviews to current rules and the submitted input | A reviewed plan can reject an intervening rule edit before it applies | [test/redirect-manager.test.mjs](../../ecosystem/packages/redirect-manager/test/redirect-manager.test.mjs) · review digests, per-rule impact, trace, status filters and guarded removal work on private rules (implementation: src/store.mjs) |
| Report exact per-rule before and after values during review | Operators see which target or status will change before approving the import | [test/redirect-manager.test.mjs](../../ecosystem/packages/redirect-manager/test/redirect-manager.test.mjs) · review digests, per-rule impact, trace, status filters and guarded removal work on private rules (implementation: src/store.mjs) |
| Trace stored redirect chains privately | Operators can diagnose the redirect hops and final destination with bounded work | [test/redirect-manager.test.mjs](../../ecosystem/packages/redirect-manager/test/redirect-manager.test.mjs) · review digests, per-rule impact, trace, status filters and guarded removal work on private rules (implementation: src/store.mjs) |
| Filter stored redirects by response status | An operator can audit permanent and temporary rules separately | [test/redirect-manager.test.mjs](../../ecosystem/packages/redirect-manager/test/redirect-manager.test.mjs) · review digests, per-rule impact, trace, status filters and guarded removal work on private rules (implementation: src/store.mjs) |
| Support a guarded rule removal | A reviewer cannot accidentally remove a rule changed after inspection | [test/redirect-manager.test.mjs](../../ecosystem/packages/redirect-manager/test/redirect-manager.test.mjs) · review digests, per-rule impact, trace, status filters and guarded removal work on private rules (implementation: src/store.mjs) |

### P09 Localization

[src/locales.mjs](../../ecosystem/packages/localization/src/locales.mjs), [src/server.mjs](../../ecosystem/packages/localization/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/localization.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Infer RTL direction based on language script | Arabic and other RTL content presents correctly by default | [test/locales.test.mjs](../../ecosystem/packages/localization/test/locales.test.mjs) · right-to-left scripts infer direction while explicit direction remains authoritative (implementation: src/locales.mjs) |
| Set or disable x-default independently of routing default | Sites can distinguish their hreflang default from locale routing | [test/locales.test.mjs](../../ecosystem/packages/localization/test/locales.test.mjs) · an explicit x-default locale may differ from the routing default or be disabled (implementation: src/locales.mjs) |
| Offer exact translation lookup | An integration can demand a translation instead of receiving fallback content | [test/locales.test.mjs](../../ecosystem/packages/localization/test/locales.test.mjs) · exact lookup refuses fallback without changing the normal caller (implementation: src/locales.mjs) |
| Suppress hreflang output on noindex variants while retaining language switching | Links are coherent with the selected variant's indexability | [test/locales.test.mjs](../../ecosystem/packages/localization/test/locales.test.mjs) · a noindex version remains switchable and suppresses its hreflang links (implementation: src/locales.mjs) |
| Sort sitemap output by published URL | Equivalent CMS inventories yield the same sitemap regardless of source order | [test/locales.test.mjs](../../ecosystem/packages/localization/test/locales.test.mjs) · the sitemap serializes in URL order independent of CMS input order (implementation: src/locales.mjs) |

### P10 Content Importer

[scripts/normalize.py](../../ecosystem/packages/content-importer/scripts/normalize.py). [Candidate receipt](../../ecosystem/evidence/content-importer.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Support operator-selected semicolon and tab CSV delimiters | Regional and tool-specific exports can use the normal importer | [test/importer.test.mjs](../../ecosystem/packages/content-importer/test/importer.test.mjs) · local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types (implementation: scripts/normalize.py) |
| Reject ragged CSV rows | The normalizer no longer discards trailing values or silently fills missing columns | [test/importer.test.mjs](../../ecosystem/packages/content-importer/test/importer.test.mjs) · local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types (implementation: scripts/normalize.py) |
| Reject duplicate fields in JSON records | Conflicting duplicate object keys cannot silently overwrite reviewed input | [test/importer.test.mjs](../../ecosystem/packages/content-importer/test/importer.test.mjs) · local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types (implementation: scripts/normalize.py) |
| Reject duplicate fields in generic XML entries | Conflicting elements cannot silently overwrite reviewed input | [test/importer.test.mjs](../../ecosystem/packages/content-importer/test/importer.test.mjs) · local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types (implementation: scripts/normalize.py) |
| Fold accents for generated legacy slugs and require explicit unrepresentable slugs | Accented Latin titles retain recognizable paths and unsupported inferred names fail clearly | [test/importer.test.mjs](../../ecosystem/packages/content-importer/test/importer.test.mjs) · local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types (implementation: scripts/normalize.py) |
| Map explicit WXR custom content types to reviewed CMS model keys | Operators can import a supported export's custom record types as drafts | [test/importer.test.mjs](../../ecosystem/packages/content-importer/test/importer.test.mjs) · local normalization handles explicit dialect, shape checking, duplicate fields, Unicode slugs and WXR custom types (implementation: scripts/normalize.py) |

### P11 SEO Toolkit

[src/index.mjs](../../ecosystem/packages/seo-toolkit/src/index.mjs). [Candidate receipt](../../ecosystem/evidence/seo-toolkit.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Flag duplicate metadata descriptions | SEO reviewers can distinguish reused descriptions from missing ones | [test/plugin.test.mjs](../../ecosystem/packages/seo-toolkit/test/plugin.test.mjs) · duplicated metadata descriptions normalize case and spacing (implementation: src/index.mjs) |
| Exclude page self-links from orphan detection | An anchor back to the same page no longer masks the absence of inbound links | [test/plugin.test.mjs](../../ecosystem/packages/seo-toolkit/test/plugin.test.mjs) · self-links cannot hide an orphan (implementation: src/index.mjs) |
| Suppress orphan findings when link extraction is incomplete | SEO output does not infer absence of links from a truncated source | [test/plugin.test.mjs](../../ecosystem/packages/seo-toolkit/test/plugin.test.mjs) · a limited link source suppresses unsupported orphan conclusions (implementation: src/index.mjs) |
| Distinguish redirected links in remote probe output | Reviewers can route to canonical links without probing the redirect destination | [test/plugin.test.mjs](../../ecosystem/packages/seo-toolkit/test/plugin.test.mjs) · redirects are reported separately and probe coverage exposes its budget (implementation: src/index.mjs) |
| Report probe eligibility, attempts and unavailable replies | The operator can interpret incomplete checks and the probe budget | [test/plugin.test.mjs](../../ecosystem/packages/seo-toolkit/test/plugin.test.mjs) · redirects are reported separately and probe coverage exposes its budget (implementation: src/index.mjs) |

### P12 Schema Builder

[src/index.mjs](../../ecosystem/packages/schema-builder/src/index.mjs). [Candidate receipt](../../ecosystem/evidence/schema-builder.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Validate and render FAQPage question and answer items | Structured FAQs can use bounded, typed Schema.org output | [test/plugin.test.mjs](../../ecosystem/packages/schema-builder/test/plugin.test.mjs) · FAQ schema produces bounded typed Question and Answer items (implementation: src/index.mjs) |
| Render same-site breadcrumb lists with explicit positions | Sites can publish ordered navigation context without off-site trail items | [test/plugin.test.mjs](../../ecosystem/packages/schema-builder/test/plugin.test.mjs) · breadcrumb order is explicit and linked items stay on the public site (implementation: src/index.mjs) |
| Normalize language tags on articles and courses | Localized entries can disclose their language semantically | [test/plugin.test.mjs](../../ecosystem/packages/schema-builder/test/plugin.test.mjs) · articles and courses emit canonical language tags (implementation: src/index.mjs) |
| Support controlled Event status values | Cancelled, moved or rescheduled events can publish an explicit typed status | [test/plugin.test.mjs](../../ecosystem/packages/schema-builder/test/plugin.test.mjs) · event status emits an approved Schema.org enum (implementation: src/index.mjs) |
| Validate local business opening times and weekdays | Businesses can declare multiple days and intervals including overnight hours | [test/plugin.test.mjs](../../ecosystem/packages/schema-builder/test/plugin.test.mjs) · business hours accept distinct weekdays and overnight intervals (implementation: src/index.mjs) |

### P13 Analytics

[src/cli.mjs](../../ecosystem/packages/analytics/src/cli.mjs), [src/client.mjs](../../ecosystem/packages/analytics/src/client.mjs), [src/server.mjs](../../ecosystem/packages/analytics/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/analytics.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Skip malformed analytics page or endpoint addresses | Unexpected input no longer raises an exception in integrations | [test/analytics.test.mjs](../../ecosystem/packages/analytics/test/analytics.test.mjs) · client declines malformed URLs, unsupplied event names and ambiguous campaign attribution (implementation: src/client.mjs and src/server.mjs) |
| Gate browser events by an optional reviewed event allowlist | Unrecognized names can be refused before any network dispatch | [test/analytics.test.mjs](../../ecosystem/packages/analytics/test/analytics.test.mjs) · client declines malformed URLs, unsupplied event names and ambiguous campaign attribution (implementation: src/client.mjs and src/server.mjs) |
| Leave campaign attribution blank on repeated campaign parameters | Ambiguous inputs no longer credit whichever tag appeared first | [test/analytics.test.mjs](../../ecosystem/packages/analytics/test/analytics.test.mjs) · client declines malformed URLs, unsupplied event names and ambiguous campaign attribution (implementation: src/client.mjs and src/server.mjs) |
| Support filtering private reports by an allowlisted referrer | Operators can inspect aggregate referral traffic without recording another identifier | [test/analytics.test.mjs](../../ecosystem/packages/analytics/test/analytics.test.mjs) · protected reports filter allowlisted referrers and fill zero days only within retention (implementation: src/client.mjs and src/server.mjs) |
| Fill missing daily rows with zeros only inside retention | Chart consumers get a continuous timeline without fabricating observations before available history | [test/analytics.test.mjs](../../ecosystem/packages/analytics/test/analytics.test.mjs) · protected reports filter allowlisted referrers and fill zero days only within retention (implementation: src/client.mjs and src/server.mjs) |

### P14 Newsletter

[src/cli.mjs](../../ecosystem/packages/newsletter/src/cli.mjs), [src/server.mjs](../../ecosystem/packages/newsletter/src/server.mjs), [src/store.mjs](../../ecosystem/packages/newsletter/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/newsletter.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Return a compact private campaign inventory | Operators can identify historical campaigns without reading message bodies | [test/newsletter.test.mjs](../../ecosystem/packages/newsletter/test/newsletter.test.mjs) · Inventory rows omit draft body. |
| Filter campaigns by audience segment | Segment-specific review can ignore unrelated issues | [test/newsletter.test.mjs](../../ecosystem/packages/newsletter/test/newsletter.test.mjs) · Exact editors and all selections return different IDs. |
| Filter by campaign lifecycle state | Operators can select drafts or completed work directly | [test/newsletter.test.mjs](../../ecosystem/packages/newsletter/test/newsletter.test.mjs) · Draft list contains 25 rows and completed scope is empty. |
| Filter by inclusive creation time | Operators can focus on newly authored campaigns | [test/newsletter.test.mjs](../../ecosystem/packages/newsletter/test/newsletter.test.mjs) · Creation instant matches newer item only. |
| Page with stable ordering and explicit continuation | Campaign lists can grow beyond one page | [test/newsletter.test.mjs](../../ecosystem/packages/newsletter/test/newsletter.test.mjs) · 32 fixture IDs are returned once across two pages. |

### P15 Forms Builder

[src/server.mjs](../../ecosystem/packages/forms-builder/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/forms-builder.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter submissions by notification outcome | Operators can isolate failed or disabled notifications | [test/forms.test.mjs](../../ecosystem/packages/forms-builder/test/forms.test.mjs) · Off returns both fixture rows while failed returns zero. |
| Filter by saved form revision | Submissions remain attributable after a definition changes | [test/forms.test.mjs](../../ecosystem/packages/forms-builder/test/forms.test.mjs) · Revision one returns only the historical submission. |
| Select an inclusive UTC lower bound | Operators can start a case review at an exact instant | [test/forms.test.mjs](../../ecosystem/packages/forms-builder/test/forms.test.mjs) · Revision two matches at the boundary. |
| Select an exclusive UTC upper bound | Adjacent reporting windows avoid duplicate submissions | [test/forms.test.mjs](../../ecosystem/packages/forms-builder/test/forms.test.mjs) · Boundary before excludes the new submission. |
| Return explicit continuation for the filtered inbox | An exact page size is not evidence of more results | [test/forms.test.mjs](../../ecosystem/packages/forms-builder/test/forms.test.mjs) · 26 matching responses span pages of 25 and one. |

### P16 Popup Builder

[src/client.mjs](../../ecosystem/packages/popup-builder/src/client.mjs), [src/config.mjs](../../ecosystem/packages/popup-builder/src/config.mjs), [src/server.mjs](../../ecosystem/packages/popup-builder/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/popup-builder.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Apply explicit route exclusions | A broad route prefix can include private account subroutes | [test/popup.test.mjs](../../ecosystem/packages/popup-builder/test/popup.test.mjs) · Exclusion blocks account/edit but leaves sibling accounts path eligible. |
| Prioritize configured promotions | Equal-time mounts need operator-controlled ordering | [test/popup.test.mjs](../../ecosystem/packages/popup-builder/test/popup.test.mjs) · Higher priority ID is returned first. |
| Distinguish pending promotions in offline preview | Operators need to confirm a future campaign without enabling it | [test/popup.test.mjs](../../ecosystem/packages/popup-builder/test/popup.test.mjs) · Preview returns not_started before launch. |
| Distinguish expired promotions in offline preview | Operators should be able to explain a disappeared promotion | [test/popup.test.mjs](../../ecosystem/packages/popup-builder/test/popup.test.mjs) · Preview reports expired at its exact end. |
| Skip delay timers ending outside campaign schedule | Late route arrivals should not schedule an unshowable modal | [test/popup.test.mjs](../../ecosystem/packages/popup-builder/test/popup.test.mjs) · One second remaining rejects a 1.5-second delay. |

### P17 Social Publisher

[src/server.mjs](../../ecosystem/packages/social-publisher/src/server.mjs), [src/service.mjs](../../ecosystem/packages/social-publisher/src/service.mjs), [src/store.mjs](../../ecosystem/packages/social-publisher/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/social-publisher.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter queue by delivery visibility | Operators need to isolate private or public posts without inspecting content | [test/social.test.mjs](../../ecosystem/packages/social-publisher/test/social.test.mjs) · Private view returns only the fixture private draft. |
| Filter queue by inclusive delivery start | Operators can review an upcoming publish window | [test/social.test.mjs](../../ecosystem/packages/social-publisher/test/social.test.mjs) · Exact start retains both scheduled drafts. |
| Filter queue by exclusive delivery cutoff | Adjacent windows avoid duplicates | [test/social.test.mjs](../../ecosystem/packages/social-publisher/test/social.test.mjs) · An exact cutoff excludes both matching drafts. |
| Sort the queue by delivery time | Creation order can disagree with when work will run | [test/social.test.mjs](../../ecosystem/packages/social-publisher/test/social.test.mjs) · Fixture oldest-to-deliver differs from creation and is sorted correctly. |
| Return continuation inside authorized queue | Review teams can traverse more than 25 posts without widening access | [test/social.test.mjs](../../ecosystem/packages/social-publisher/test/social.test.mjs) · Page two contains two rows and writer still sees only own draft. |

### P18 Search

[src/index.mjs](../../ecosystem/packages/search/src/index.mjs), [src/server.mjs](../../ecosystem/packages/search/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/search.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Assert required result IDs | Operator fixture can verify a critical known page ranks | [test/search.test.mjs](../../ecosystem/packages/search/test/search.test.mjs) · Required good ID passes and missing best ID fails. |
| Assert blocked result IDs without storing queries | Operators can detect irrelevant results in controlled ranking fixtures | [test/search.test.mjs](../../ecosystem/packages/search/test/search.test.mjs) · Existing blocked hit fails and deleted hit passes. |
| Assert minimum result count | Preview detects empty or unexpectedly thin rankings | [test/search.test.mjs](../../ecosystem/packages/search/test/search.test.mjs) · Observed two pass while a one-row synthetic result fails minimum. |
| Assert maximum result count with a lookahead | Page limit alone cannot prove an upper result bound | [test/search.test.mjs](../../ecosystem/packages/search/test/search.test.mjs) · Limit one returns one display row and two observed hits fail maximum. |
| Assert complete ranked coverage | Team can fail promotion when a preview is truncated | [test/search.test.mjs](../../ecosystem/packages/search/test/search.test.mjs) · Lookahead truncation fails completion and untruncated fixture passes. |

### P19 Campaign Manager

[src/analytics.mjs](../../ecosystem/packages/campaign-manager/src/analytics.mjs), [src/cli.mjs](../../ecosystem/packages/campaign-manager/src/cli.mjs). [Candidate receipt](../../ecosystem/evidence/campaign-manager.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Compare two live periods in one CLI command | Operators previously needed to manually join separate outputs | [test/live-report.test.mjs](../../ecosystem/packages/campaign-manager/test/live-report.test.mjs) · CLI compare-live returns exactly the compared scoped result. |
| Compare landing totals as signed deltas | An archived aggregate cannot identify period lift on its own | [test/live-report.test.mjs](../../ecosystem/packages/campaign-manager/test/live-report.test.mjs) · Nine and three landings produce positive six. |
| Compare conversion totals as signed deltas | A campaign can earn more visits while generating fewer conversions | [test/live-report.test.mjs](../../ecosystem/packages/campaign-manager/test/live-report.test.mjs) · Four and six conversions produce negative two. |
| Withhold delta on incomplete retention | Missing history must not appear as zero performance | [test/live-report.test.mjs](../../ecosystem/packages/campaign-manager/test/live-report.test.mjs) · Partial comparison returns complete false and null change. |
| Require equal nonoverlapping dates for comparison | Unequal or overlapping periods distort changes | [test/live-report.test.mjs](../../ecosystem/packages/campaign-manager/test/live-report.test.mjs) · Invalid period lengths and overlap fail before outgoing requests. |

### P20 Reviews & Testimonials

[src/server.mjs](../../ecosystem/packages/reviews-testimonials/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/reviews-testimonials.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Scope reviews to an exact collection | Moderators manage multiple customer groups | [test/reviews.test.mjs](../../ecosystem/packages/reviews-testimonials/test/reviews.test.mjs) · Unknown group returns empty and verified group match stays in roofing. |
| Filter by verification evidence | Moderators need to confirm verified claims independently | [test/reviews.test.mjs](../../ecosystem/packages/reviews-testimonials/test/reviews.test.mjs) · Positive fixture returns the evidence-backed review only. |
| Filter currently featured testimonials | Moderators can review consented public curation independently | [test/reviews.test.mjs](../../ecosystem/packages/reviews-testimonials/test/reviews.test.mjs) · Only featured review appears when testimonial is true. |
| Filter by minimum submitted rating | Operators can prioritize rating-specific reviews | [test/reviews.test.mjs](../../ecosystem/packages/reviews-testimonials/test/reviews.test.mjs) · Both known rating-five submissions appear at minimum five. |
| Page a coherent scoped moderation queue | Moderators need predictable navigation beyond 25 rows | [test/reviews.test.mjs](../../ecosystem/packages/reviews-testimonials/test/reviews.test.mjs) · Twenty-six reviews in the selected collection occupy pages of 25 and one; another collection is excluded. |

### P21 Commerce

[src/orders.mjs](../../ecosystem/packages/commerce/src/orders.mjs), [src/server.mjs](../../ecosystem/packages/commerce/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/commerce.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter stock by SKU prefix | Operators can review a product family without an external export | [test/commerce.test.mjs](../../ecosystem/packages/commerce/test/commerce.test.mjs) · Moss report excludes pine stock. |
| Filter by maximum available units | Stock managers can isolate restock candidates | [test/commerce.test.mjs](../../ecosystem/packages/commerce/test/commerce.test.mjs) · Maximum zero returns precisely the two out-of-stock SKUs. |
| Sort low-stock entries first | Threshold alone does not convey urgency | [test/commerce.test.mjs](../../ecosystem/packages/commerce/test/commerce.test.mjs) · Out-of-stock moss SKU precedes the higher-stock SKU. |
| Return exact inventory and zero-stock counts for filters | Operators need summary counts across pages | [test/commerce.test.mjs](../../ecosystem/packages/commerce/test/commerce.test.mjs) · Two matches and one unavailable SKU are counted. |
| Page distinct stock rows after applying scope | Catalogs exceed 25 stock records | [test/commerce.test.mjs](../../ecosystem/packages/commerce/test/commerce.test.mjs) · Fixture follows offset 25 to the remaining two records and buyer is denied. |

### P22 Payments

[src/server.mjs](../../ecosystem/packages/payments/src/server.mjs), [src/store.mjs](../../ecosystem/packages/payments/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/payments.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter reconciliation by payment or refund kind | Different operational queues use different recovery steps | [test/payments.test.mjs](../../ecosystem/packages/payments/test/payments.test.mjs) · Payment-only fixture stays visible and refund report is empty. |
| Filter by exact Commerce order | Support can find one reconciliation without scanning orders | [test/payments.test.mjs](../../ecosystem/packages/payments/test/payments.test.mjs) · Known order matches and unrelated order does not. |
| Filter by delivery disposition | Pending dispatch and payment review are distinct workflows | [test/payments.test.mjs](../../ecosystem/packages/payments/test/payments.test.mjs) · Pending matches fixture and payment_review does not. |
| Filter unresolved work by exclusive creation instant | Operators can triage work older than a cutoff | [test/payments.test.mjs](../../ecosystem/packages/payments/test/payments.test.mjs) · Exact creation time is excluded by before. |
| Order unresolved work newest first when requested | Investigations often start from a recent outage | [test/payments.test.mjs](../../ecosystem/packages/payments/test/payments.test.mjs) · Two stored payment attempts sort in opposite orders with no mutation. |

### P23 Memberships

[src/memberships.mjs](../../ecosystem/packages/memberships/src/memberships.mjs), [src/server.mjs](../../ecosystem/packages/memberships/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/memberships.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter operator resources by active flag | Managers can audit disabled resources separately | [test/memberships.test.mjs](../../ecosystem/packages/memberships/test/memberships.test.mjs) · Inactive filter returns only the retired fixture while active returns the two live resources. |
| Filter rule mode | Rank and named-tier policies need separate review | [test/memberships.test.mjs](../../ecosystem/packages/memberships/test/memberships.test.mjs) · Tier mode selects the bronze named-tier resource. |
| Filter by exact named tier | Membership managers can inspect changes affecting one entitlement | [test/memberships.test.mjs](../../ecosystem/packages/memberships/test/memberships.test.mjs) · Bronze matches and gold is excluded from named-tier references. |
| Filter minimum-rank rules by maximum rank | Managers can find content affected by rank changes | [test/memberships.test.mjs](../../ecosystem/packages/memberships/test/memberships.test.mjs) · Rank three matches with cutoff three and is absent at two. |
| Search resource titles privately | Managers can locate content while inventory omits member bodies | [test/memberships.test.mjs](../../ecosystem/packages/memberships/test/memberships.test.mjs) · READING finds both titles and a body-only substring finds none. |

### P24 Subscriptions

[src/server.mjs](../../ecosystem/packages/subscriptions/src/server.mjs), [src/store.mjs](../../ecosystem/packages/subscriptions/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/subscriptions.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter undelivered entitlements by plan | Operators triage per-plan sync incidents | [test/subscriptions.test.mjs](../../ecosystem/packages/subscriptions/test/subscriptions.test.mjs) · Current plan matches and another reviewed plan is absent. |
| Filter by provider state | Active and past-due subscriptions need different handling | [test/subscriptions.test.mjs](../../ecosystem/packages/subscriptions/test/subscriptions.test.mjs) · Active returns the pending fixture and past_due returns none. |
| Distinguish grants from revoke-only projections | Operators can isolate revocation failures | [test/subscriptions.test.mjs](../../ecosystem/packages/subscriptions/test/subscriptions.test.mjs) · A canceled projection is selected as revoke despite retaining its prior paid tier. |
| Filter pending paid-through dates before a UTC instant | Near-expiry cases deserve prioritization | [test/subscriptions.test.mjs](../../ecosystem/packages/subscriptions/test/subscriptions.test.mjs) · Exact cutoff excludes and one millisecond later includes. |
| Offer expiry-prioritized entitlement queue | Operators need an explicit order for outstanding claims | [test/subscriptions.test.mjs](../../ecosystem/packages/subscriptions/test/subscriptions.test.mjs) · Two dated grants sort by actual expiry before a revocation with no active-through instant. |

### P25 Digital Downloads

[src/claims.mjs](../../ecosystem/packages/digital-downloads/src/claims.mjs), [src/server.mjs](../../ecosystem/packages/digital-downloads/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/digital-downloads.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter history by exact order reference | Buyers can locate a purchase without exposing other accounts | [test/downloads.test.mjs](../../ecosystem/packages/digital-downloads/test/downloads.test.mjs) · Both delivered records match the owner order and another account sees no rows. |
| Filter delivered history by file key | Multi-file purchase support needs file-specific receipts | [test/downloads.test.mjs](../../ecosystem/packages/digital-downloads/test/downloads.test.mjs) · Unknown file key produces no results. |
| Filter by inclusive delivery start | Buyers can locate deliveries since a precise instant | [test/downloads.test.mjs](../../ecosystem/packages/digital-downloads/test/downloads.test.mjs) · Both fixture deliveries at the exact start are shown. |
| Filter by exclusive delivery cutoff | History windows stay nonoverlapping | [test/downloads.test.mjs](../../ecosystem/packages/digital-downloads/test/downloads.test.mjs) · Exact cutoff excludes both fixture deliveries. |
| Expose explicit download-history continuation | Buyers need predictable navigation beyond 25 records | [test/downloads.test.mjs](../../ecosystem/packages/digital-downloads/test/downloads.test.mjs) · The authorized store returns a 26th lookahead delivery at the same cursor position on the next page. |

### P26 Discounts & Coupons

[src/discounts.mjs](../../ecosystem/packages/discounts-coupons/src/discounts.mjs), [src/server.mjs](../../ecosystem/packages/discounts-coupons/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/discounts-coupons.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter redemptions by canonical coupon code | Managers can reconcile one promotion without retaining quote inputs | [test/discounts.test.mjs](../../ecosystem/packages/discounts-coupons/test/discounts.test.mjs) · Uppercase active code matches and an unrelated code does not. |
| Filter immutable redemption amounts by currency | Managers must not mix orders across currencies | [test/discounts.test.mjs](../../ecosystem/packages/discounts-coupons/test/discounts.test.mjs) · USD matches the saved receipt and CAD is empty. |
| Report only discounts meeting a minor-unit threshold | Managers can prioritize material discounts without floating-point conversion | [test/discounts.test.mjs](../../ecosystem/packages/discounts-coupons/test/discounts.test.mjs) · Exact discount is included and threshold plus one yields no results. |
| Filter by inclusive redemption start | Operators can reconcile one accounting date range | [test/discounts.test.mjs](../../ecosystem/packages/discounts-coupons/test/discounts.test.mjs) · Saved redemption at the exact start matches. |
| Filter by exclusive redemption cutoff | Adjacent accounting windows avoid double-counting | [test/discounts.test.mjs](../../ecosystem/packages/discounts-coupons/test/discounts.test.mjs) · Exact redemption instant is excluded at cutoff. |

### P27 Shipping

[src/fulfillment.mjs](../../ecosystem/packages/shipping/src/fulfillment.mjs), [src/server.mjs](../../ecosystem/packages/shipping/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/shipping.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter shipment work by the method captured on each order. | Warehouse teams can isolate a carrier handoff without visiting every shipment. | [test/shipping.test.mjs](../../ecosystem/packages/shipping/test/shipping.test.mjs) |
| Filter work by a half-open update-time interval. | Adjacent shifts can reconcile updates without duplicate boundary records. | [test/shipping.test.mjs](../../ecosystem/packages/shipping/test/shipping.test.mjs) |
| Support oldest-first shipment queues. | Operators can address the longest-waiting work first. | [test/shipping.test.mjs](../../ecosystem/packages/shipping/test/shipping.test.mjs) |
| Expose a bounded configurable shipment page size and continuation. | A small handoff screen can fetch only the capacity it can display. | [test/shipping.test.mjs](../../ecosystem/packages/shipping/test/shipping.test.mjs) |
| Return the filtered workload total on request. | Operators can measure remaining work independently of the displayed page. | [test/shipping.test.mjs](../../ecosystem/packages/shipping/test/shipping.test.mjs) |

### P28 Taxes

[src/records.mjs](../../ecosystem/packages/taxes/src/records.mjs), [src/server.mjs](../../ecosystem/packages/taxes/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/taxes.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter tax receipts by checkout currency. | Reconciliation can isolate monetary units. | [test/taxes.test.mjs](../../ecosystem/packages/taxes/test/taxes.test.mjs) |
| Filter tax receipts by calculation provider, including legacy configured-rate receipts. | Operators can identify receipts produced by one calculator during a migration. | [test/taxes.test.mjs](../../ecosystem/packages/taxes/test/taxes.test.mjs) |
| Filter tax evidence by a half-open receipt-time window. | Reconciliation can match a reporting interval exactly. | [test/taxes.test.mjs](../../ecosystem/packages/taxes/test/taxes.test.mjs) |
| Expose adjustable page sizes for private tax history. | Large audits can page through summaries without each request returning 50 items. | [test/taxes.test.mjs](../../ecosystem/packages/taxes/test/taxes.test.mjs) |
| Aggregate counts and tax totals per currency across the entire filtered result. | Operators can compare settlement ledgers without summing incompatible currencies or only the first page. | [test/taxes.test.mjs](../../ecosystem/packages/taxes/test/taxes.test.mjs) |

### P29 Donations

[src/server.mjs](../../ecosystem/packages/donations/src/server.mjs), [src/store.mjs](../../ecosystem/packages/donations/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/donations.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter private contribution history by currency. | Funds can be reconciled within one accounting currency. | [test/donations.test.mjs](../../ecosystem/packages/donations/test/donations.test.mjs) |
| Filter contribution history by one-time or recurring interval. | Operator review can distinguish monthly agreements from single gifts. | [test/donations.test.mjs](../../ecosystem/packages/donations/test/donations.test.mjs) |
| Filter by effective current contribution state. | A newly verified donation moves from held to paid in the right work queue, and expired holds can be reviewed distinctly. | [test/donations.test.mjs](../../ecosystem/packages/donations/test/donations.test.mjs) |
| Filter private history by creation-time range. | An operator can reconstruct the history for a particular period. | [test/donations.test.mjs](../../ecosystem/packages/donations/test/donations.test.mjs) |
| Offer a compact ledger projection without donor identity or purpose text. | Financial reconciliation can avoid transferring donor personal data. | [test/donations.test.mjs](../../ecosystem/packages/donations/test/donations.test.mjs) |

### P30 Affiliate Manager

[src/attribution.mjs](../../ecosystem/packages/affiliate-manager/src/attribution.mjs), [src/server.mjs](../../ecosystem/packages/affiliate-manager/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/affiliate-manager.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter payout reports by settlement currency. | Reports can isolate one payout denomination. | [test/affiliates.test.mjs](../../ecosystem/packages/affiliate-manager/test/affiliates.test.mjs) |
| Filter conversions by checked settlement state. | Operators can review fully refunded and unchecked conversions explicitly. | [test/affiliates.test.mjs](../../ecosystem/packages/affiliate-manager/test/affiliates.test.mjs) |
| Filter prior checks by an epoch-millisecond cutoff. | Operators can identify older reconciliation checks that need refreshing. | [test/affiliates.test.mjs](../../ecosystem/packages/affiliate-manager/test/affiliates.test.mjs) |
| Support configurable bounded partner-report pages. | A small reconciliation workflow can continue at the returned page offset. | [test/affiliates.test.mjs](../../ecosystem/packages/affiliate-manager/test/affiliates.test.mjs) |
| Roll up reviewed and gross commissions independently for each currency. | Operators can reconcile all selected records while keeping checked and unsettled money distinguishable. | [test/affiliates.test.mjs](../../ecosystem/packages/affiliate-manager/test/affiliates.test.mjs) |

### P31 Bookings

[src/server.mjs](../../ecosystem/packages/bookings/src/server.mjs), [src/store.mjs](../../ecosystem/packages/bookings/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/bookings.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter private shifts by service. | Staff can prepare for one appointment type. | [test/bookings.test.mjs](../../ecosystem/packages/bookings/test/bookings.test.mjs) |
| Filter shift appointments by stored local time zone. | A multi-zone operator can separate expected staff workloads without changing historical appointment time. | [test/bookings.test.mjs](../../ecosystem/packages/bookings/test/bookings.test.mjs) |
| Offer a schedule-only report without customer name or email. | A staff schedule handoff can omit personal contact data. | [test/bookings.test.mjs](../../ecosystem/packages/bookings/test/bookings.test.mjs) |
| Page through appointments inside the shift window. | Busy shifts can paginate beyond the old first-page cap. | [test/bookings.test.mjs](../../ecosystem/packages/bookings/test/bookings.test.mjs) |
| Report filtered workload in appointments and confirmed minutes overlapping the selected window. | Staff can estimate workload without counting cancelled time or double-counting bookings on adjacent shifts. | [test/bookings.test.mjs](../../ecosystem/packages/bookings/test/bookings.test.mjs) |

### P32 Events

[src/events.mjs](../../ecosystem/packages/events/src/events.mjs), [src/server.mjs](../../ecosystem/packages/events/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/events.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter registration rosters by registration-time interval. | Event operators can isolate an intake batch. | [test/events.test.mjs](../../ecosystem/packages/events/test/events.test.mjs) |
| Filter rosters by paid, refunded or free ticket association. | Financial exceptions remain distinguishable from free attendees. | [test/events.test.mjs](../../ecosystem/packages/events/test/events.test.mjs) |
| Expose configurable roster pagination. | Check-in teams can work through large rosters in bounded requests. | [test/events.test.mjs](../../ecosystem/packages/events/test/events.test.mjs) |
| Report total, checked-in, awaiting and cancelled counts for the selected roster. | Managers can reconcile attendance independently of the current page. | [test/events.test.mjs](../../ecosystem/packages/events/test/events.test.mjs) |
| Provide a counts-only roster view under the existing manager permission. | Staff planning can omit attendee rows. | [test/events.test.mjs](../../ecosystem/packages/events/test/events.test.mjs) |

### P33 Directories

[src/index.mjs](../../ecosystem/packages/directories/src/index.mjs). [Candidate receipt](../../ecosystem/evidence/directories.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Normalize diacritics when matching directory query text. | Searchers can find accented listing labels using basic keyboard spellings. | [test/directories.test.mjs](../../ecosystem/packages/directories/test/directories.test.mjs) |
| Match multiple required taxonomy terms. | Directory readers can narrow results to listings in all selected groups. | [test/directories.test.mjs](../../ecosystem/packages/directories/test/directories.test.mjs) |
| Apply multiple exact typed custom-field facets. | Visitors can combine attributes without scanning unrelated listings. | [test/directories.test.mjs](../../ecosystem/packages/directories/test/directories.test.mjs) |
| Apply inclusive range filters to configured numeric custom fields. | Directory users can select a practical value range. | [test/directories.test.mjs](../../ecosystem/packages/directories/test/directories.test.mjs) |
| Sort by a configured numeric field with deterministic tie-breaking. | Numeric comparisons remain useful and page ordering stays stable with equal values. | [test/directories.test.mjs](../../ecosystem/packages/directories/test/directories.test.mjs) |

### P34 CRM

[src/crm.mjs](../../ecosystem/packages/crm/src/crm.mjs), [src/server.mjs](../../ecosystem/packages/crm/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/crm.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter CRM contacts by literal name text. | Operators can find a known contact without downloading the full ledger. | [test/crm.test.mjs](../../ecosystem/packages/crm/test/crm.test.mjs) |
| Filter the unassigned intake queue within existing ownership checks. | Managers can triage unowned contacts without exposing them to scoped readers. | [test/crm.test.mjs](../../ecosystem/packages/crm/test/crm.test.mjs) |
| Require multiple CRM tags together. | Contact segments can combine existing classification dimensions. | [test/crm.test.mjs](../../ecosystem/packages/crm/test/crm.test.mjs) |
| Continue sorted contact lists using a stable ID cursor. | An intervening record does not shift every later page. | [test/crm.test.mjs](../../ecosystem/packages/crm/test/crm.test.mjs) |
| Return a filtered contact count independent of pagination. | An operator can measure the matching segment while preserving visibility. | [test/crm.test.mjs](../../ecosystem/packages/crm/test/crm.test.mjs) |

### P35 Lead Manager

[src/leads.mjs](../../ecosystem/packages/lead-manager/src/leads.mjs), [src/server.mjs](../../ecosystem/packages/lead-manager/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/lead-manager.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter the lead queue by owner or unassigned status. | Managers can balance work while readers only see their existing assignments. | [test/leads.test.mjs](../../ecosystem/packages/lead-manager/test/leads.test.mjs) |
| Filter leads by original intake source. | Operators can isolate a form or campaign referral. | [test/leads.test.mjs](../../ecosystem/packages/lead-manager/test/leads.test.mjs) |
| Select a bounded follow-up range. | An operator can prepare upcoming actions without scanning the full queue. | [test/leads.test.mjs](../../ecosystem/packages/lead-manager/test/leads.test.mjs) |
| Identify open leads missing a follow-up. | Managers can find work without a next step while closed leads stay out. | [test/leads.test.mjs](../../ecosystem/packages/lead-manager/test/leads.test.mjs) |
| Summarize filtered state counts before cursor pagination. | Operators can reconcile the whole filtered queue independently of the displayed page. | [test/leads.test.mjs](../../ecosystem/packages/lead-manager/test/leads.test.mjs) |

### P36 Learning Management

[src/learning.mjs](../../ecosystem/packages/learning-management/src/learning.mjs), [src/server.mjs](../../ecosystem/packages/learning-management/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/learning-management.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Report per-module completion and unavailable lesson counts. | Learners can understand where work remains. | [test/learning.test.mjs](../../ecosystem/packages/learning-management/test/learning.test.mjs) |
| Provide a next action for quizzes, regular lessons, certificates or unavailable content. | A learner can tell which action applies without inspecting private assessment data. | [test/learning.test.mjs](../../ecosystem/packages/learning-management/test/learning.test.mjs) |
| Filter attempt history to a course lesson. | Learners can examine a specific assessment. | [test/learning.test.mjs](../../ecosystem/packages/learning-management/test/learning.test.mjs) |
| Filter passing and failed attempts. | A learner can focus on a relevant attempt outcome. | [test/learning.test.mjs](../../ecosystem/packages/learning-management/test/learning.test.mjs) |
| Limit attempt evidence to current lesson revisions when requested. | An older quiz revision can remain visible historically while being excluded from current evidence. | [test/learning.test.mjs](../../ecosystem/packages/learning-management/test/learning.test.mjs) |
| Page through attempt receipts. | A longer attempt history remains available beyond the default page. | [test/learning.test.mjs](../../ecosystem/packages/learning-management/test/learning.test.mjs) |

### P37 Community

[src/community.mjs](../../ecosystem/packages/community/src/community.mjs), [src/server.mjs](../../ecosystem/packages/community/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/community.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter member discussion lists by locked or open status. | Members can find discussions that still accept replies. | [test/community.test.mjs](../../ecosystem/packages/community/test/community.test.mjs) |
| Choose discussion creation order instead of latest activity. | Members can discover newly started topics even if older discussions received newer replies. | [test/community.test.mjs](../../ecosystem/packages/community/test/community.test.mjs) |
| Page eligible member discussion lists with explicit boundaries. | Members can continue a busy group without changing its tier gate. | [test/community.test.mjs](../../ecosystem/packages/community/test/community.test.mjs) |
| Report visible post counts without hidden posts. | Members can gauge participation without revealing moderated content. | [test/community.test.mjs](../../ecosystem/packages/community/test/community.test.mjs) |
| Filter moderator reports by group, reason or disposition. | Moderators can triage a specific work queue without changing access rules. | [test/community.test.mjs](../../ecosystem/packages/community/test/community.test.mjs) |

### P38 Comments

[src/comments.mjs](../../ecosystem/packages/comments/src/comments.mjs), [src/server.mjs](../../ecosystem/packages/comments/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/comments.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter the protected moderation queue to a CMS entry. | Moderators can focus on a specific article or page. | [test/comments.test.mjs](../../ecosystem/packages/comments/test/comments.test.mjs) |
| Filter the moderation queue by an age cutoff. | A moderator can address older reviews first. | [test/comments.test.mjs](../../ecosystem/packages/comments/test/comments.test.mjs) |
| Offer smaller moderation pages and continuation offsets. | Large queues remain navigable in bounded packets. | [test/comments.test.mjs](../../ecosystem/packages/comments/test/comments.test.mjs) |
| Report counts by moderation state inside the selected content/time scope. | Operators can measure pending, approved and hidden work independent of page size. | [test/comments.test.mjs](../../ecosystem/packages/comments/test/comments.test.mjs) |
| Show whether an approval could become public given the parent ancestry. | Moderators can see a hidden ancestor's effect before saving a decision. | [test/comments.test.mjs](../../ecosystem/packages/comments/test/comments.test.mjs) |

### P39 Job Board

[src/jobs.mjs](../../ecosystem/packages/job-board/src/jobs.mjs), [src/server.mjs](../../ecosystem/packages/job-board/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/job-board.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Add an exact public employer filter. | Search text could match similar organizations. | [scripts/verify-cms.mjs](../../ecosystem/packages/job-board/scripts/verify-cms.mjs) |
| Support alphabetic job ordering. | Closing order alone made a known listing hard to locate. | [scripts/verify-cms.mjs](../../ecosystem/packages/job-board/scripts/verify-cms.mjs) |
| Size public listing pages and return a continuation offset. | Consumers previously had to assume the fixed page size. | [scripts/verify-cms.mjs](../../ecosystem/packages/job-board/scripts/verify-cms.mjs) |
| Size private applicant pages independently. | Reviewers can load a focused portion of the scoped inbox. | [test/jobs.test.mjs](../../ecosystem/packages/job-board/test/jobs.test.mjs) |
| Return valid transitions for the current application state. | Clients should render actions from the authoritative workflow. | [scripts/verify-cms.mjs](../../ecosystem/packages/job-board/scripts/verify-cms.mjs) |

### P40 Client Portal

[src/server.mjs](../../ecosystem/packages/client-portal/src/server.mjs), [src/store.mjs](../../ecosystem/packages/client-portal/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/client-portal.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter project activity by post kind. | The mixed feed could bury material updates. | [test/portal.test.mjs](../../ecosystem/packages/client-portal/test/portal.test.mjs) |
| Filter project activity by staff or client role. | Support review workflows need to distinguish staff communication. | [test/portal.test.mjs](../../ecosystem/packages/client-portal/test/portal.test.mjs) |
| Select a bounded activity page size. | The fixed page size forced small clients to consume unused bodies. | [test/portal.test.mjs](../../ecosystem/packages/client-portal/test/portal.test.mjs) |
| Poll newer posts from an ascending checkpoint. | Older-only paging lost its place when reconciling incoming events. | [test/portal.test.mjs](../../ecosystem/packages/client-portal/test/portal.test.mjs) |
| Fetch private per-kind counts and newest ID without post bodies. | A summary view does not need to retrieve project communications. | [test/portal.test.mjs](../../ecosystem/packages/client-portal/test/portal.test.mjs) |

### P41 Backup & Restore

[src/cli.mjs](../../ecosystem/packages/backup-restore/src/cli.mjs). [Candidate receipt](../../ecosystem/evidence/backup-restore.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Order candidates using the native snapshot timestamp across database names. | Lexical names prioritized the database prefix over recency. | [test/backups.test.mjs](../../ecosystem/packages/backup-restore/test/backups.test.mjs) |
| Reject receipts with duplicate fields. | A repeated digest or integrity field otherwise overrode an earlier value. | [test/backups.test.mjs](../../ecosystem/packages/backup-restore/test/backups.test.mjs) |
| Bind named receipts to their expected snapshot basename. | A copied receipt could be accepted for another identically valued file. | [test/backups.test.mjs](../../ecosystem/packages/backup-restore/test/backups.test.mjs) |
| Project bounded failure reasons for automated policy checks. | Generic invalid status did not distinguish a digest failure from an identity mismatch. | [test/backups.test.mjs](../../ecosystem/packages/backup-restore/test/backups.test.mjs) |
| Require an operator-selected minimum verified snapshot count. | A passive inventory could not fail a scheduled readiness check. | [test/backups.test.mjs](../../ecosystem/packages/backup-restore/test/backups.test.mjs) |
| Enforce a maximum age separately from integrity. | Valid old snapshots do not meet freshness requirements. | [test/backups.test.mjs](../../ecosystem/packages/backup-restore/test/backups.test.mjs) |

### P42 Security Center

[src/activity.mjs](../../ecosystem/packages/security-center/src/activity.mjs), [src/review.mjs](../../ecosystem/packages/security-center/src/review.mjs), [src/server.mjs](../../ecosystem/packages/security-center/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/security-center.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Separate inconclusive anonymous probes from demonstrated public access. | Transport and maintenance responses should not be reported as verified public access. | [test/security.test.mjs](../../ecosystem/packages/security-center/test/security.test.mjs) |
| Flag roles with unreadable permission records. | Malformed records previously disappeared from actionable findings. | [test/security.test.mjs](../../ecosystem/packages/security-center/test/security.test.mjs) |
| Identify targeted authorization credential delegation in custom roles. | A role can manage credentials without a broad administrator grant. | [test/security.test.mjs](../../ecosystem/packages/security-center/test/security.test.mjs) |
| Configure the dependency audit freshness threshold. | Different operations require a review cadence between one and thirty days. | [test/security.test.mjs](../../ecosystem/packages/security-center/test/security.test.mjs) |
| Distinguish a denied activity source from an unconfigured one. | A missing permission can otherwise look like an empty event feed. | [test/security.test.mjs](../../ecosystem/packages/security-center/test/security.test.mjs) |
| Aggregate redacted activity into event and failure counts by action. | Operators need a condensed evidence view in high-volume activity. | [test/security.test.mjs](../../ecosystem/packages/security-center/test/security.test.mjs) |

### P43 Performance

[src/measure.mjs](../../ecosystem/packages/performance/src/measure.mjs), [src/server.mjs](../../ecosystem/packages/performance/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/performance.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Present median probe timing alongside existing budget metrics. | Peak-like metrics alone cannot describe typical observations. | [test/performance.test.mjs](../../ecosystem/packages/performance/test/performance.test.mjs) |
| Report a route's observed status distribution. | The final response status hid intermittent HTTP failures. | [test/performance.test.mjs](../../ecosystem/packages/performance/test/performance.test.mjs) |
| Retain sample counts when a later probe fails. | Losing prior observation counts obscured the difference between no and partial coverage. | [test/performance.test.mjs](../../ecosystem/packages/performance/test/performance.test.mjs) |
| Summarize measured, violated and unavailable route coverage. | One overall verdict did not explain what the probe could establish. | [test/performance.test.mjs](../../ecosystem/packages/performance/test/performance.test.mjs) |
| Decline comparisons when measurement profile digests differ. | Comparing altered sites, sample counts or budgets produces misleading deltas. | [test/performance.test.mjs](../../ecosystem/packages/performance/test/performance.test.mjs) |
| Keep the last valid report after a runner error. | A failed refresh could destroy the operator's earlier baseline. | [test/performance.test.mjs](../../ecosystem/packages/performance/test/performance.test.mjs) |

### P44 Accessibility

[src/index.mjs](../../ecosystem/packages/accessibility/src/index.mjs). [Candidate receipt](../../ecosystem/evidence/accessibility.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Detect unnamed linked anchors. | The previous accessibility scan covered controls and headings but missed link navigation. | [test/accessibility.test.mjs](../../ecosystem/packages/accessibility/test/accessibility.test.mjs) |
| Detect unnamed image-map links. | An area can be navigable even without an anchor element. | [test/accessibility.test.mjs](../../ecosystem/packages/accessibility/test/accessibility.test.mjs) |
| Detect frames lacking a meaningful title or label. | Users need ways to distinguish embedded documents. | [test/accessibility.test.mjs](../../ecosystem/packages/accessibility/test/accessibility.test.mjs) |
| Report conflicting explicit review identifiers. | A silent duplicate breaks attribution when tracking a finding across scans. | [test/accessibility.test.mjs](../../ecosystem/packages/accessibility/test/accessibility.test.mjs) |
| Report scanned, hidden and capped evidence with contrast availability. | The previous finite scan omitted useful coverage context. | [test/accessibility.test.mjs](../../ecosystem/packages/accessibility/test/accessibility.test.mjs) |
| Honor explicit role=none for non-focusable decorative images. | Equivalent decorative semantics were handled inconsistently. | [test/accessibility.test.mjs](../../ecosystem/packages/accessibility/test/accessibility.test.mjs) |

### P45 Privacy Manager

[src/privacy.mjs](../../ecosystem/packages/privacy-manager/src/privacy.mjs), [src/server.mjs](../../ecosystem/packages/privacy-manager/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/privacy-manager.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Choose the bounded private request page size. | Operators often need a narrow pending queue without fetching a full page. | [test/privacy.test.mjs](../../ecosystem/packages/privacy-manager/test/privacy.test.mjs) |
| Continue via a scoped request cursor. | Offset-only pagination could shift beneath a changing queue. | [test/privacy.test.mjs](../../ecosystem/packages/privacy-manager/test/privacy.test.mjs) |
| Reject contradictory query states and page controls. | Silent precedence can cause the reviewer to act on the wrong subset. | [scripts/verify-cms.mjs](../../ecosystem/packages/privacy-manager/scripts/verify-cms.mjs) |
| Report queue counts and aged open requests under the current authorization. | Operators need prioritization without browsing subjects and request detail. | [test/privacy.test.mjs](../../ecosystem/packages/privacy-manager/test/privacy.test.mjs) |
| Project actions appropriate to the exact actor, state and request version. | A single UI must reflect the different review and subject permissions. | [test/privacy.test.mjs](../../ecosystem/packages/privacy-manager/test/privacy.test.mjs) |
| Disclose retention candidates beyond the signed first batch. | A bounded cleanup must not be mistaken for full retention coverage. | [test/privacy.test.mjs](../../ecosystem/packages/privacy-manager/test/privacy.test.mjs) |

### P46 Activity Log

[src/audit.mjs](../../ecosystem/packages/activity-log/src/audit.mjs), [src/server.mjs](../../ecosystem/packages/activity-log/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/activity-log.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter by the sanitized target identifier. | A type filter alone required operators to sift through unrelated records. | [test/activity.test.mjs](../../ecosystem/packages/activity-log/test/activity.test.mjs) |
| Filter and project recognized HTTP methods. | Audit investigations need to distinguish editing from reading without exposing raw paths. | [test/activity.test.mjs](../../ecosystem/packages/activity-log/test/activity.test.mjs) |
| Freeze the upper event ID for a multi-page audit window. | New events could enter reconstructed evidence after the investigator set the scope. | [test/activity.test.mjs](../../ecosystem/packages/activity-log/test/activity.test.mjs) |
| Poll forward from a stable checkpoint. | The existing descending cursor could only move toward older rows. | [test/activity.test.mjs](../../ecosystem/packages/activity-log/test/activity.test.mjs) |
| Summarize bounded status and action evidence without row contents. | A trend review need not expose audit details. | [test/activity.test.mjs](../../ecosystem/packages/activity-log/test/activity.test.mjs) |

### P47 Automation

[src/contracts.mjs](../../ecosystem/packages/automation/src/contracts.mjs), [src/server.mjs](../../ecosystem/packages/automation/src/server.mjs), [src/service.mjs](../../ecosystem/packages/automation/src/service.mjs), [src/store.mjs](../../ecosystem/packages/automation/src/store.mjs). [Candidate receipt](../../ecosystem/evidence/automation.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| List current rules through the authenticated operator interface. | Operators needed the exact active configuration without reading deployment files. | [test/automation.test.mjs](../../ecosystem/packages/automation/test/automation.test.mjs) |
| Explain which predicates rejected a preview rule. | Matching alone did not explain unexpected non-admission. | [test/automation.test.mjs](../../ecosystem/packages/automation/test/automation.test.mjs) |
| Filter retained runs by workflow state. | A mixed queue hid runs needing action. | [test/automation.test.mjs](../../ecosystem/packages/automation/test/automation.test.mjs) |
| Filter retained runs by stable rule identity. | Operators must isolate one configured workflow from similarly timed runs. | [test/automation.test.mjs](../../ecosystem/packages/automation/test/automation.test.mjs) |
| Project due times for actionable runs. | A queued state without schedule context was difficult to assess. | [test/automation.test.mjs](../../ecosystem/packages/automation/test/automation.test.mjs) |
| Poll ordered run history using a typed sequence checkpoint. | Legacy history snapshots were bounded without a way to stream updates. | [test/automation.test.mjs](../../ecosystem/packages/automation/test/automation.test.mjs) |

### P48 AI Editorial Assistant

[src/proposals.mjs](../../ecosystem/packages/ai-editorial-assistant/src/proposals.mjs). [Candidate receipt](../../ecosystem/evidence/ai-editorial-assistant.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Bind the normalized brief, mode, scope and exact sources to a review digest. | Source digests alone did not pin the approved provider request. | [test/proposals.test.mjs](../../ecosystem/packages/ai-editorial-assistant/test/proposals.test.mjs) |
| Opt into a published-only source policy. | Some editorial workflows must never include private drafts even for privileged operators. | [test/proposals.test.mjs](../../ecosystem/packages/ai-editorial-assistant/test/proposals.test.mjs) |
| Cap UTF-8 excerpt bytes without splitting characters. | A character-count cap sent different byte volumes for multilingual content. | [test/proposals.test.mjs](../../ecosystem/packages/ai-editorial-assistant/test/proposals.test.mjs) |
| Project source line spans for validated citations. | Reviewers previously had to search excerpts by hand. | [test/proposals.test.mjs](../../ecosystem/packages/ai-editorial-assistant/test/proposals.test.mjs) |
| Collapse repeated citations without removing distinct evidence. | Repeated provider output obscured the actual evidence set. | [test/proposals.test.mjs](../../ecosystem/packages/ai-editorial-assistant/test/proposals.test.mjs) |
| Reject whitespace-only suggestions and questions. | The workflow could accept an apparently valid result with no usable text. | [test/proposals.test.mjs](../../ecosystem/packages/ai-editorial-assistant/test/proposals.test.mjs) |

### P49 Publishing House

[src/handoffs.mjs](../../ecosystem/packages/publishing-house/src/handoffs.mjs), [src/server.mjs](../../ecosystem/packages/publishing-house/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/publishing-house.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Plan a verified target before a draft handoff without writing. | Operators need to inspect the exact reviewed destination before approval. | [test/publishing-house.test.mjs](../../ecosystem/packages/publishing-house/test/publishing-house.test.mjs) |
| Distinguish unlinked, linked and reconciliation-required handoffs. | Ambiguous previous attempts must not look like new opportunities to create a draft. | [test/publishing-house.test.mjs](../../ecosystem/packages/publishing-house/test/publishing-house.test.mjs) |
| Bind an optional reviewed draft digest to actual creation. | A reviewed Factory package alone did not pin the final draft payload. | [ecosystem/scripts/verify-publishing-house.test.mjs](../../ecosystem/scripts/verify-publishing-house.test.mjs) |
| Project well-formed receipt provenance and bind it to the reviewed Factory evidence during planning. | The prior receipt listed only package and CMS entry identity. | [test/publishing-house.test.mjs](../../ecosystem/packages/publishing-house/test/publishing-house.test.mjs) |
| Fail closed on duplicate or inconsistent legacy catalog entries. | A shifting inventory can misidentify an import and create an incorrect duplicate. | [test/publishing-house.test.mjs](../../ecosystem/packages/publishing-house/test/publishing-house.test.mjs) |
| Bound legacy reconciliation inventory before a possible write. | A legacy scan needs a finite scope when the CMS pagination contract misbehaves. | [test/publishing-house.test.mjs](../../ecosystem/packages/publishing-house/test/publishing-house.test.mjs) |

### P50 Agent Control Center

[src/evidence.mjs](../../ecosystem/packages/agent-control-center/src/evidence.mjs), [src/server.mjs](../../ecosystem/packages/agent-control-center/src/server.mjs). [Candidate receipt](../../ecosystem/evidence/agent-control-center.json).

| Improvement | Why it matters | Behavioral proof |
| --- | --- | --- |
| Filter the authorized assignment list by agent key. | Operators often need to locate one agent's owned work. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
| Filter the authorized list by CMS entry. | A single content review can involve many unrelated assignments. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
| Search authorized assignment labels by literal text. | Reviewers need to find an assignment without knowing its registry key. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
| Filter evidence by its declared source. | Reviewing one evidence type need not read unrelated artifact files. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
| Page evidence before opening the selected files. | Consumers can bound local artifact I/O and response content. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
| Distinguish fresh, stale and ambiguous evidence clocks. | A readable artifact is not necessarily current enough to review. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
| Identify the approvals the actor is eligible to request. | A general administrator flag did not explain which active linked capabilities supported approval. | [test/control.test.mjs](../../ecosystem/packages/agent-control-center/test/control.test.mjs) |
