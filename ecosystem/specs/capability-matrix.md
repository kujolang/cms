# CMS expansion capability matrix

The [baseline](../evidence/baseline.md) identifies released versus local
source. The [mission inventory](../mission.json) links the acceptance scope,
dependency graph, source, independent review and evidence for each deliverable.

| Capability | CMS contract | Studio or runtime surface | Qualification and remaining work |
| --- | --- | --- | --- |
| Package intake and discovery | Public catalog, contracts, administrative manifest, ZIP intake and SHA-256 receipts | Versioned search, gated upload, settings and activation | Inactive installs and same-identity upgrades verified. The provider-dependent lifecycle still needs unified plugin rollback. |
| Identity and operator access | CMS sessions, roles, audit, scoped Ability execution and approval | Signed-in Studio, independent connector roles, approvals and operator surfaces | Disposable role and ownership boundaries verified. Some connectors require operator-owned authenticated ingress. |
| Content and media | Entry and revision APIs, content models, taxonomy, menus and media | Studio pages, typed models, visual editing and portable blueprint CLI | Atomic composition, completed-response loss, replay and conflict coverage. Full Studio blueprint authoring remains open. |
| Public delivery and SEO | Anonymous published content, SEO/schema and WebMCP discovery | 30 separate theme runtimes and public navigation | Responsive browser and live delivery fixtures. Linux container qualification previews, promotes and rolls back all 29 candidates against the pinned Journal baseline. |
| Theme promotion | CMS registration and public content stay independent of deployment | Local Linux controller, verified digest, preview and stable ingress | Hosted Docker passed live promotion and rollback. Rootless Workcell verified the engine contract offline. |
| Marketing and commercial records | Native content and plugin health; separate protected connectors | Forms, CRM, sandbox checkout, subscriptions, downloads and reporting | Real local composition with provider protocol fixtures. Provider account qualification remains open. |
| Workspace operations | Native identity, configuration, connector health and discovery | Studio extension list, schema-based scalar settings and runtime checks; package CLIs and private APIs | Native role checks, revision-bound saves and read-only browser projections passed. Extension-owned workspaces and complex settings remain open. |
| Editorial agents | Capability permissions, reviewed proposals, private draft and approval | Dispatch, RunLedger, AI workflow connectors and retained Publishing House pack | Offline and retained-run composition verified. Fresh model execution with full model/provider qualification is open. |
| Accessibility | Browser theme output and independent accessibility audit | Responsive Chromium captures, structural and supported contrast tests | Automated and focused keyboard checks. Assistive technology and human review remain package-specific. |
| Recovery and release | CMS backup, protected archive intake, migrations and audit | Restore preview, digest-pinned catalogs, build, acceptance and strict release reports | Recovery and artifact tests pass in documented scope. Release eligibility depends on complete mission evidence. |

The [architecture decisions](architecture.md) place CMS, Studio, independent
extensions and deployment in separate runtime boundaries. These Kujo Spec
contracts enumerate all 99 specific acceptance criteria. The catalog test
checks that their mission IDs and exact criteria match the ledger.

- [Foundations](expansion-infrastructure.spec.json)
- [Themes](expansion-theme.spec.json)
- [Plugins](expansion-plugin.spec.json)
- [Blueprints](expansion-blueprint.spec.json)
