# CMS plugin design and operations pass

## Repository

- Repository `kujolang/cms` on `codex/cms-extension-ecosystem`
- Baseline `01908fd`
- Verified code `347ab762b15c9cc154eea8f67f30d18ccb572ed2`
- Scope includes installed plugin management, the private catalog, and the 50 prerelease plugin ZIPs at version 1.0.0.
- Runtime dependencies include Kujo CMS, Node.js, and SQLite. Chromium runs the browser acceptance checks.

## Baseline

The exact archive runner passed 336 tests across all 50 plugins. The ecosystem verifier matched 90 pinned artifacts. Existing operator entry points were checked against their manifests and package test scripts. The previous Page Builder verified draft editing and responsive preview, but the stored blocks did not carry a presentation contract.

## Findings and changes

| ID | Priority | Area | Finding and evidence | Change and verification |
| --- | --- | --- | --- | --- |
| CMS-01 | P1 | Page Builder and Content Blocks | Draft composition stored content and preview width without a page or block design model. The portable renderer had no way to reproduce a design choice. | Added bounded page presets and individual block controls, copy and paste, undo and redo, and matching published output. A Chromium fixture verifies styles persist and reappear when a saved draft reopens. An isolated iframe check verifies dark-palette paragraph contrast. |
| CMS-02 | P1 | Forms Builder | The preview and public form provided fixed presentation and fixed submit and success wording. Editing order could strand conditional fields. | Added versioned presentation and copy controls, drag and keyboard reordering, condition order checks, and reference preservation on rename. Chromium tested the same design on the published form and its duplicated draft. |
| CMS-03 | P1 | Analytics | Report consumers had the CLI, HTTP, and Ability surfaces, but no operator dashboard for traffic breakdowns. | Added a private report workspace with dates, dimensions, pagination, and CSV export. The screen uses the existing authorized breakdown endpoint. Chromium exercised credential entry, grouping, and locking the view. |
| CMS-04 | P2 | Campaign Manager | Under concurrent verification the CLI produced a complete report but one subprocess did not exit before its test deadline. | One-shot HTTP requests close their connections. Scoped report assertions retain the original time limit and verify connection teardown. |
| CMS-05 | P2 | Popup Builder | All promotions used one presentation. A visible dialog could outlive its configured campaign window. | Added three appearance controls using approved choices and scheduled closure of visible expired promotions. The native test covers targeting, focus, Escape, and consent. |
| CMS-06 | P1 | Reviews and Testimonials | Public collections shared one fixed appearance. The server-rendered submit button could be used before its browser handler was installed. | Added per-collection, revision-guarded styling shared by reviews and testimonial pages. The submit button is enabled when the module installs its handler. Chromium verified styling, submission, and stale moderation handling. |
| CMS-07 | P1 | All 50 plugins | The private catalog required individual package descriptors and gave operators no uniform first-run inspection of an installed plugin. Settings patches could validate each submitted field while making a previously valid combination invalid. | Added bulk catalog generation from all 50 pinned ZIPs and their exact README files. The authenticated inspection route and CLI report activation, recorded archive identity, incomplete setup, and declared abilities and connectors. The settings endpoint checks supported whole-configuration constraints. A real CMS fixture installs and inspects each manifest and checks redaction and access boundaries. |

## Coverage and compatibility

The shared changes apply to all 50 plugins. Product-specific changes are listed above. Exact archive tests cover each package at its own public entry points. Native checks run when a package supplies a CMS fixture. Alternative browser or connector checks cover the changed packages called out above.

Portable documents still use `kujo.cms.blocks/v1`. Appearance is optional. Existing unstyled block documents retain their output. Published themes render appearance when they load the current Content Blocks renderer and stylesheet. Forms and reviews can still read their prior records. Review collection styles live in a separate additive table. The new inspector and catalog metadata are additive and expose no endpoint URLs, private settings values, filesystem paths, or credentials.

No dependency, plugin version, or deployment change was needed. No comparative latency or memory improvement was measured. The inspector returns summary definitions and points operators to the existing disclosure endpoints for full Ability schemas.

The affected ZIP sizes were: Content Blocks 12,399 → 14,551 bytes · Page Builder 25,769 → 28,537 bytes · Analytics 17,940 → 22,635 bytes · Forms Builder 34,141 → 36,704 bytes · Popup Builder 18,007 → 18,822 bytes · Campaign Manager 14,606 → 14,645 bytes · Reviews & Testimonials 26,466 → 28,001 bytes. The interface uses native controls and existing approval, report, authorization, and revision boundaries. Component tests covered bounded input and predictable rejection. Production infrastructure, browser matrices beyond the recorded Chromium checks, and cross-theme pixel parity were outside this verification pass.

## Security and external consumers

The settings and inspection checks cover permission gates and redacted configuration. Browser design inputs map to fixed choices. Dark-palette preview text was checked against the actual browser foreground. Connector health and Ability execution keep their existing endpoint policy and approval boundaries.

Theme adapters outside this repository can opt in to the new design classes by updating the renderer and stylesheet together. Product-specific behavior beyond the seven named changes retains its existing contracts and is covered here by package tests and shared operator inspection.

## Verification receipt

- `node ecosystem/scripts/certify.mjs --summary` matched 90 pinned artifacts.
- `node ecosystem/scripts/verify-plugin-archives.mjs --details` passed all 50 exact ZIP suites with 340 tests.
- `KUJO_BIN=… node --test --test-concurrency=2 ecosystem/scripts/verify-native-packages.mjs` passed 30 native package checks, including 29 plugin packages.
- Chromium passed Page Builder draft round-tripping and contrast, Forms Builder conditional submission, Popup Builder interactions, Reviews moderation and collection styling, and the new Analytics dashboard smoke test.
- `node --test ecosystem/scripts/verify-plugin-inspection.test.mjs ecosystem/scripts/verify-extension-settings.test.mjs ecosystem/scripts/catalog.test.mjs` covered installation status, all 50 plugin keys, catalog filtering, and structured settings.
- `node ecosystem/scripts/prepare-local-catalog.mjs --plugins` generated 50 prerelease plugin entries with operating details and guides.
- `CMS_GATE_RUN_PERF=false KUJO_BIN=… bash scripts/run-release-gate.sh` passed release checks, including operational load, backup, and restore. The separate optional comparative performance gate was skipped.

## Plugin-by-plugin receipt

Every row below was exercised by the installed-plugin inspection and has a pinned archive and matching operator guide.

| Package | Runtime | Baseline tests | Final tests | Additional live checks | Product-specific change |
| --- | --- | ---: | ---: | --- | --- |
| P01 Content Blocks | browser | 10 | 11 | CMS runtime package | Portable page and block design |
| P02 Page Builder | connector | 7 | 7 | Page Builder composition and palette | Visual design and revision workflows |
| P03 Custom Fields | hybrid | 12 | 12 | CMS runtime package | Shared catalog and inspection |
| P04 Content Models | connector | 8 | 8 | CMS runtime package | Shared catalog and inspection |
| P05 Editorial Workflow | connector | 12 | 12 | CMS runtime package | Shared catalog and inspection |
| P06 Content Templates | hybrid | 14 | 14 | CMS runtime package | Shared catalog and inspection |
| P07 Media Manager | connector | 4 | 4 | CMS runtime package | Shared catalog and inspection |
| P08 Redirect Manager | connector | 8 | 8 | CMS runtime package | Shared catalog and inspection |
| P09 Localization | connector | 9 | 9 | CMS runtime package | Shared catalog and inspection |
| P10 Content Importer | connector | 6 | 6 | Installed-state API | Shared catalog and inspection |
| P11 SEO Toolkit | browser | 11 | 11 | Installed-state API | Shared catalog and inspection |
| P12 Schema Builder | browser | 12 | 12 | Installed-state API | Shared catalog and inspection |
| P13 Analytics | hybrid | 9 | 9 | Reporting dashboard | Reporting dashboard |
| P14 Newsletter | connector | 12 | 12 | CMS runtime package | Shared catalog and inspection |
| P15 Forms Builder | hybrid | 9 | 10 | CMS runtime package, Form design and conditional submission | Form design and field movement |
| P16 Popup Builder | hybrid | 5 | 6 | Targeting and focus | Promotion appearance and expiry |
| P17 Social Publisher | connector | 9 | 9 | CMS runtime package | Shared catalog and inspection |
| P18 Search | connector | 12 | 12 | CMS runtime package | Shared catalog and inspection |
| P19 Campaign Manager | browser | 7 | 7 | Live Analytics connector report | One-shot reporting transport |
| P20 Reviews & Testimonials | hybrid | 5 | 6 | CMS runtime package, Public styles and moderation | Collection appearance and submit readiness |
| P21 Commerce | connector | 11 | 11 | Installed-state API | Shared catalog and inspection |
| P22 Payments | connector | 9 | 9 | CMS runtime package | Shared catalog and inspection |
| P23 Memberships | connector | 5 | 5 | CMS runtime package | Shared catalog and inspection |
| P24 Subscriptions | hybrid | 7 | 7 | CMS runtime package | Shared catalog and inspection |
| P25 Digital Downloads | connector | 3 | 3 | Installed-state API | Shared catalog and inspection |
| P26 Discounts & Coupons | connector | 4 | 4 | CMS runtime package | Shared catalog and inspection |
| P27 Shipping | connector | 4 | 4 | Installed-state API | Shared catalog and inspection |
| P28 Taxes | connector | 7 | 7 | Installed-state API | Shared catalog and inspection |
| P29 Donations | hybrid | 6 | 6 | CMS runtime package | Shared catalog and inspection |
| P30 Affiliate Manager | connector | 3 | 3 | Installed-state API | Shared catalog and inspection |
| P31 Bookings | connector | 8 | 8 | CMS runtime package | Shared catalog and inspection |
| P32 Events | connector | 5 | 5 | CMS runtime package | Shared catalog and inspection |
| P33 Directories | browser | 6 | 6 | Installed-state API | Shared catalog and inspection |
| P34 CRM | connector | 4 | 4 | CMS runtime package | Shared catalog and inspection |
| P35 Lead Manager | connector | 5 | 5 | CMS runtime package | Shared catalog and inspection |
| P36 Learning Management | connector | 4 | 4 | CMS runtime package | Shared catalog and inspection |
| P37 Community | connector | 5 | 5 | CMS runtime package | Shared catalog and inspection |
| P38 Comments | connector | 4 | 4 | Installed-state API | Shared catalog and inspection |
| P39 Job Board | connector | 3 | 3 | CMS runtime package | Shared catalog and inspection |
| P40 Client Portal | connector | 4 | 4 | CMS runtime package | Shared catalog and inspection |
| P41 Backup & Restore | browser | 1 | 1 | Installed-state API | Shared catalog and inspection |
| P42 Security Center | connector | 5 | 5 | Installed-state API | Shared catalog and inspection |
| P43 Performance | connector | 6 | 6 | Installed-state API | Shared catalog and inspection |
| P44 Accessibility | browser | 6 | 6 | Installed-state API | Shared catalog and inspection |
| P45 Privacy Manager | connector | 6 | 6 | CMS runtime package | Shared catalog and inspection |
| P46 Activity Log | connector | 1 | 1 | Installed-state API | Shared catalog and inspection |
| P47 Automation | hybrid | 7 | 7 | CMS runtime package | Shared catalog and inspection |
| P48 AI Editorial Assistant | connector | 8 | 8 | Installed-state API | Shared catalog and inspection |
| P49 Publishing House | connector | 3 | 3 | Installed-state API | Shared catalog and inspection |
| P50 Agent Control Center | connector | 5 | 5 | CMS runtime package | Shared catalog and inspection |
