# Portable Themes and Plugins

Kujo CMS treats themes and plugins as portable, versioned contracts instead of installation-specific database records.

## Theme packages

A theme repository includes `kujo-theme.json` at its root. The manifest identifies the package, compatible CMS contract, frontend entrypoints, templates, assets, settings schema, defaults, supported content types, menu locations, and distribution metadata.

Themes remain ordinary frontend projects. They can use any framework that consumes the CMS delivery API. The manifest gives installers, marketplaces, deployment tools, agents, and the administration interface one stable way to understand and configure the project.

The backend does not execute theme code. It can register a validated manifest directly, or verify and extract a ZIP that a trusted upload adapter stages in its configured inbox. Deployment tooling builds frontend artifacts in an isolated environment and connects them to the CMS URL.

Lifecycle:

1. Create a frontend repository with `kujo-theme.json`.
2. Validate it with `POST /v1/themes/validate` or `bash scripts/cms-extensions.sh theme:validate kujo-theme.json`.
3. Install it with `POST /v1/themes/install` or the CLI equivalent.
4. Configure settings against `settings_schema`.
5. Activate exactly one installed theme.
6. Export the normalized, secret-free manifest from `GET /v1/themes/:id/export`.

[`examples/extensions/starter-theme/kujo-theme.json`](../examples/extensions/starter-theme/kujo-theme.json) is the canonical starter.

The Field Notes frontend is a complete reusable theme package in the independent [`cms-field-notes-theme`](https://github.com/kujolang/cms-field-notes-theme) repository. The CMS showcase bundles it as the default, but the standalone repository contains only the public theme so creators can fork, remix, package, and distribute it without the administration application.

The `cms-example` administration frontend provides separate **Themes** and **Plugins** screens, where an administrator can drag in or choose a ZIP, install it, optionally activate it immediately, and manage installed extensions. Its server adapter forwards a bounded base64 upload to the CMS. The CMS is the authoritative verifier: it uses hardened extraction, rejects traversal and unsafe links, enforces compressed and expanded limits, requires one canonical manifest, computes the package digest, and stores the normalized manifest with a bounded receipt. It does not execute uploaded code during installation.

## Plugin packages

A plugin repository includes `kujo-plugin.json`. Its manifest declares identity, compatibility, runtime type, capabilities, subscribed events, optional Abilities API descriptors, configuration schema, defaults, and distribution metadata.

Supported runtime declarations are:

- `connector`: a trusted external service integrated through a server-side adapter.
- `webhook`: an HTTPS event receiver registered with a separately supplied shared secret.
- `browser`: a frontend module loaded by a theme or administration application.
- `hybrid`: a package with more than one of those components.

Installing a manifest does not install webhook secrets, provider credentials, or executable code. Secrets are configured separately through protected operational routes. Plugins install inactive unless activation is explicitly requested.

Installing a newer manifest for an existing package preserves its current activation state and configured settings unless the request supplies replacements. This makes package upgrades safe for customer-specific configuration while keeping activation an explicit lifecycle decision.

[`examples/extensions/starter-plugin/kujo-plugin.json`](../examples/extensions/starter-plugin/kujo-plugin.json) is the canonical starter.

[`cms-contact-form`](https://github.com/kujolang/cms-contact-form) is the full plugin showcase. It combines a framework-neutral contact-form web component with a standalone SQLite-backed connector, protected moderation API, matching CLI, OpenAPI discovery, declared agent abilities, origin policy, rate limiting, honeypot filtering, hashed client addresses, and signed notification delivery for email or automation adapters.

## Administration extensions

Both manifest types accept an optional `admin` object. `admin.icon` supplies an HTTPS, root-relative, or package-relative branded image for the Themes or Plugins card. `author.url` makes the creator name link to its verified HTTPS destination.

`admin.navigation` contains at most 20 ordered, capability-scoped links. Each item declares `key`, `label`, an internal `/cms` path, numeric `order`, capability, and optional icon image. An item whose key matches a built-in navigation item may change only its order in Studio; it cannot replace the built-in destination or access policy. New keys add extension-owned links. Only the active theme and active plugins contribute links.

The resolved surface is available to applications and agents at `GET /v1/extensions/navigation` and through `bash scripts/cms-extensions.sh navigation`. This keeps the visual Studio sidebar, REST API, and terminal discovery on the same manifest source of truth.

Plugin manifests may also declare bounded, secret-free `abilities` and `connectors`. Ability descriptors use an allowlisted method, a safe absolute runtime path, a bounded permission, and supported input/output JSON Schemas; unknown fields and unsupported schemas are rejected during manifest validation. Active contributions are merged into `GET /v1/abilities`, `GET /v1/abilities/definitions`, `GET /v1/ai/connectors`, and MCP-ready tool discovery. Their raw package descriptors remain discoverable at `GET /v1/extensions/ai` and `bash scripts/cms-extensions.sh ai`. CMS executes an enabled plugin ability through the active plugin's configured `service_url`, its declared method and path, the standard permission check, a short-lived request-bound approval for every non-GET operation, enforced input/output schemas, outbound URL policy, a bounded timeout, and a 1 MB response ceiling. Both plugin calls and connector health checks enforce the response ceiling in the native transport, pin the resolved destination, and disable redirects. A redirect is not followed; configure the final service URL. Plugin Ability route names are prefixed with `plugin-<plugin-key>/` to prevent cross-plugin and core-name collisions. Set a runtime bearer outside the database as `CMS_PLUGIN_<NORMALIZED_PLUGIN_KEY>_BEARER`; it is never returned by discovery APIs. Private-network runtimes remain blocked by default; self-hosted operators must explicitly set `CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE=true` and a narrow `CMS_PLUGIN_HOOK_URL_ALLOWLIST`. Ability and connector states can be controlled independently from plugin activation, and connector health is available through `POST /v1/ai/connectors/:key/health` or `bash scripts/cms-ai.sh connector:health <key>`.

## Contracts and API

`GET /v1/extensions/contracts` returns the current filenames, schemas, routes, portability model, and security boundary. `GET /v1/extensions/catalog` returns installed theme manifests and active plugin manifests for discovery. `GET /v1/extensions/navigation` and `GET /v1/extensions/ai` return the active administration and AI contributions.

| Operation | Theme | Plugin |
| --- | --- | --- |
| Validate | `POST /v1/themes/validate` | `POST /v1/plugins/validate` |
| Install/update manifest | `POST /v1/themes/install` | `POST /v1/plugins/install` |
| Verify/install staged ZIP | `POST /v1/extensions/packages/ingest` | `POST /v1/extensions/packages/ingest` |
| Export | `GET /v1/themes/:id/export` | `GET /v1/plugins/:id/export` |
| Activate | `POST /v1/themes/:id/activate` | `PATCH /v1/plugins/:id` |

Validation endpoints require an authenticated CMS reader and are rate-limited. Theme installation requires `admin.settings`; plugin installation and export require `admin.plugins`. Theme exports are public because frontend manifests are distributable metadata. Every export is curated and excludes stored settings, hook secrets, credentials, and connector endpoints.

Set `CMS_EXTENSION_INBOX_DIR` to a server-only staging directory and `CMS_EXTENSION_STORE_DIR` to managed package storage. A trusted multipart upload adapter writes a simple `.zip` filename into the inbox, then calls `POST /v1/extensions/packages/ingest` with that filename and optional activation flag. The CMS computes the receipt itself and returns the installed theme or plugin. Direct manifest installation remains available for registries and deployment controllers, but its caller-supplied receipt is descriptive rather than server-verified.

Bounded administration adapters that cannot share a filesystem may call `POST /v1/extensions/packages/upload` with `data_base64` and the activation flag. Set an ingress and `CMS_MAX_BODY_BYTES` limit large enough for base64 overhead, while retaining the 16 MB decoded archive ceiling.

Both ZIP routes accept `expected_sha256` and `expected_kind`. Use the
64-character hexadecimal SHA-256 from trusted detached release metadata and
set the kind to `theme` or `plugin`. A digest mismatch returns
`package_digest_mismatch` before extraction. A kind mismatch returns
`package_kind_mismatch` before installation. Existing clients can omit
both fields. The terminal installer binds its command to the expected kind
and accepts the optional `CMS_EXTENSION_EXPECTED_SHA256` environment variable.

ZIP replacements preserve the existing extension ID, activation state, and
settings object. An explicit activation still promotes the specified package.
Test stored settings with the new runtime before replacing an archive, and keep
a copy of the previous ZIP and database backup for recovery. The CMS retains
the registered package and its verification receipt. A separate deployment
service builds and serves theme code and starts plugin runtimes.


`GET /v1/extensions/manage` gives authenticated administration adapters an all-installed catalog without exposing extension settings. Terminal users may continue to validate archives locally with `theme:install-zip` or `plugin:install-zip`; production administration surfaces should prefer staged server ingestion so the trust decision lives in CMS.

Inspect one installed plugin using `GET /v1/extensions/plugins/:key` or
`bash scripts/cms-extensions.sh plugin:inspect page_builder`. The route requires
`admin.plugins`. It reports activation state, schema validity, editable field
descriptors, declared connector and Ability names, and actionable configuration issues.
Managed ZIP installs include their recorded package digest. The response gives a configuration
indicator for external runtimes. Run the existing connector health action to
check whether the configured service is reachable. The settings endpoint also
rejects patches that would invalidate a previously valid combination of settings. Malformed
stored configuration is reported as `invalid_settings`, even when its manifest
allows empty settings. The settings endpoint returns a conflict for an unreadable
configuration object so an operator can repair the stored configuration without
losing unrelated values.


## Compatibility policy

Manifest schemas are versioned independently from package versions. Consumers must reject unsupported schema identifiers and unknown fields. New optional capabilities should use a new manifest schema when their meaning changes existing behavior.

Package authors should:

- use immutable released versions;
- publish HTTPS repository and package URLs;
- provide a `sha256-` integrity digest for downloadable artifacts;
- keep settings declarative and secret-free;
- declare the smallest capability and event surface;
- test against the public delivery contract, extension contract, and active theme payload;
- keep privileged mutations in authenticated API or Abilities API operations.

The CMS package registry is deliberately transport-neutral. A public catalog, private vendor registry, direct repository release, customer-only package server, or local file can all carry the same manifests.

### Managed installation ownership

CMS writes a `.cms-owner-<installation-id>.json` sidecar next to each newly
installed package directory. Cleanup requires an exact generated directory and
a matching extension kind/key in this server-owned record; configuration fields
cannot grant deletion authority. Keep these sidecars with the installed storage
when moving or restoring it. Legacy directories without ownership records remain
usable but are retained during replacement for operator inspection. Cleanup does
not follow directory symlinks.

## Rename a portable content model field

For a custom model declaring `kujo.cms.custom-fields/v1`, preview a field
rename with `POST /v1/content-types/:id/field-migration` and the JSON fields
`from` and `to`. The endpoint requires `admin.settings`. Preview reports the
checked and affected entries and returns a `plan_sha256`. Supply that hash in
`expected_plan` to apply the same change, or use the terminal commands:

```sh
bash scripts/cms-content.sh field:migrate 12 '{"from":"old_key","to":"new_key"}'
bash scripts/cms-content.sh field:migrate 12 \
  "$(jq -cn --arg hash "$PLAN_SHA256" '{from:"old_key",to:"new_key",expected_plan:$hash}')"
```

The migration preserves the field definition, typed values and all unrelated
content. It applies the model change and entry revisions in one transaction.
Existing destination keys, active locks on affected entries and stale plans
stop the change. The endpoint accepts at most 500 entries and 4 MiB of metadata.
Before applying, review any theme or integration references to the field.
To recover, preview and apply the reverse rename when its destination is
available. Entry snapshots that would bring back a retired key require this
model-level recovery before they can be restored.

## Test a connector replacement and recover

Use the guarded replacement path for a connector or hybrid runtime upgrade.
Retain the deployed ZIP, its settings and its independently managed service
before preparing a candidate. Deploy the reviewed candidate archive to an
approved separate service with the same runtime credential configuration.
Its deployment adapter must serve a bounded JSON health check at
`GET /health` with `ready: true`, `plugin_key`, and `archive_sha256` from the
verified archive actually running there. This is an assertion from a service
you control. The generated connector starter supports this deployment
contract, and the isolated development command only supplies the digest when
it starts from the verified extracted archive.

Read the installed plugin's current status and the `revision` from
`GET /v1/extensions/settings/plugin/:id`. Prepare a local options file with
`expected_id`, `expected_status`, `expected_revision`, and
`expected_current_sha256` from the installed package receipt. When moving
runtimes or changing the settings schema, also provide a complete `settings`
object. Include the
new `service_url` in that object when switching endpoints. Keep credentials
in protected operational configuration. Then run:

```sh
CMS_EXTENSION_EXPECTED_SHA256="$CANDIDATE_SHA256" \
  bash scripts/cms-extensions.sh plugin:replace-zip ./candidate.zip ./replacement.json
```

Both ZIP endpoints accept the same `replacement` object for an installed
plugin, with an exact `expected_sha256` and `expected_kind: "plugin"`. Native
CMS checks the candidate settings against the manifest schema. For connector
and hybrid packages, CMS checks the candidate identity and readiness without
forwarding credentials or redirects, using its configured runtime egress
policy. The replacement preserves ID and activation. A stale revision or
failed readiness check leaves the original extension in service.

If a later regression needs rollback, get the new revision and submit the
previous verified ZIP and settings to the same command. Keep both services
available through verification to allow this reversal. Ordinary ZIP imports
remain available for packages with existing install procedures. For browser
and webhook packages, verify the candidate externally before replacement
because CMS does not run a service readiness probe for these runtimes.

To browse the prerelease plugin collection privately, build the 50 plugin
archives and run `node ecosystem/scripts/prepare-local-catalog.mjs --plugins`.
The generated catalog includes an operator guide, an inspection command, and
declared runtime and capabilities for each plugin. These details describe the
package contract. The inspection command reads an installed plugin's current
registration and configuration.
