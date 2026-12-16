# Kujo CMS extension ecosystem

[Mission inventory](mission.json) · [Architecture decisions](specs/architecture.md) · [Verification evidence](evidence/verification-2026-12-09.md) · [Original baseline](evidence/baseline.md)

## Browse the catalog locally

From the CMS checkout:

```sh
python3 -m http.server --bind 127.0.0.1 --directory ecosystem/catalog 4376
```

Open `http://127.0.0.1:4376/` to filter available releases. The same deployment
serves `/catalog.json` for Studio. Set `CMS_EXTENSION_CATALOG_URL` on the Studio
server to the catalog JSON URL. Use an operator-controlled HTTPS catalog for a
remote deployment. Field Notes and Contact Form are independently maintained
and keep their existing installation and runtime instructions.

The catalog schema is `kujo.cms.catalog/v1`. Each item has a kind, key, version,
name, description, category, CMS compatibility, dependencies, verification
status and an update date. Optional URLs point to documentation, source,
screenshots, demos and version-specific archives. An archive requires a
detached lowercase SHA-256 hex digest. A relative asset URL resolves against
the catalog URL. See the local [catalog fixture](catalog/catalog.json).

## Prepare and verify release metadata

Build and test a package with its own tooling. Use the CMS validation API for
the manifest and the CMS ZIP routes for installation. The release helper
inspects an existing ZIP with the same bounded local reader as the extension
tooling. Its metadata describes the archive. CMS remains the installation
authority for extraction and validation.

```sh
node ecosystem/scripts/package-release.mjs record ./my-extension-1.0.0.zip > release.json
node ecosystem/scripts/package-release.mjs verify ./my-extension-1.0.0.zip release.json
node --test ecosystem/scripts/catalog.test.mjs
```

Store the detached release JSON alongside the archive in a protected or signed
release location. Pin the operator-approved digest during installation:

```sh
export CMS_BASE_URL=http://127.0.0.1:4200
export CMS_EXTENSION_EXPECTED_SHA256="$(jq -r .sha256 release.json)"
bash scripts/cms-extensions.sh theme:install-zip ./my-extension-1.0.0.zip
```

Provide the normal CMS administration bearer through `CMS_API_TOKEN`. Use
`plugin:install-zip` for plugins. An optional final argument `active` explicitly
activates the installed package. The CMS validates the digest and expected
kind before registration. The same ZIP command can replace a package with the
same key while retaining its settings and activation record. Back up the
database and keep the previous versioned archive before a replacement.
See [extensions](../docs/extensions.md) for the runtime boundary.

## Start an extension

Generate a package with Node.js 22 or newer and choose one of the starter
profiles below. Python 3 builds the distribution archive. Each generated
package includes its own README, development server, tests, and build command.

```sh
node ecosystem/scripts/new-extension.mjs content-theme sample_site ./sample-site "Sample site"
node ecosystem/scripts/dev-extension.mjs ./sample-site
```

The development command uses the local Kujo runtime (`KUJO_BIN` if supplied).
It builds and tests the package, generates a deterministic ZIP with release
metadata, validates it in a loopback CMS, and verifies the digest during
installation. It seeds demo data and starts the preview on a second loopback
port. Read the startup record for the URLs and private CMS token file. The
temporary database, token, and CMS inbox and storage directories are removed
when the command exits. Use `--check` to verify startup and clean up immediately.
Connectors are configured and activated inside the disposable CMS so their
health and read-only Abilities can be tested.

| Profile | Generated example |
| --- | --- |
| `theme` | Minimal page and health check |
| `content-theme` | Article listing, search, and published detail pages |
| `commerce-theme` | Product and variant pages using CMS Commerce metadata and minor-unit prices |
| `browser-plugin` | Importable browser module and an accessible interaction preview |
| `plugin` | Connector readiness endpoint and manifest declaration |
| `webhook-plugin` | CMS-signed publish event receiver with bounded in-process deduplication |
| `hybrid-plugin` | Browser module and a private connector status endpoint |
| `agent-plugin` | Schema-validated read-only CMS Ability with a protected runtime endpoint |

Run `npm run dev` in a generated package to start only its preview.
Run `npm run build`, `npm test`, and `npm run package` there to validate source,
exercise the example, and write the archive and `dist/release.json`.
Keep the package file list explicit as source and assets are added. Use the
extension CLI above to upgrade locally with a pinned archive.
Plugin builders enforce the CMS archive size limits of 64 MiB expanded and
16 MiB compressed before replacing a previous ZIP or release receipt. Theme
builders enforce release checks even when Python optimization is enabled.
Each package build stages its ZIP and receipt under the destination directory
before publishing the files. Continue to verify the receipt digest before
installing an artifact.

The commerce starter renders products using the published content contract.
Checkout is a separate integration. The webhook starter includes a signed
delivery fixture. A real sender still needs a hook URL permitted by the CMS
webhook policy and a configured shared secret. The browser module is integrated
by a consuming theme. Installed manifests register capabilities and runtime
contributions with CMS.

## Release scope

The inventory lists implementation, verification and review separately.
Only a completed end-to-end acceptance record qualifies a package as release
ready. Artifact publication, repository creation, deployment and merges require
separate authorization.

To verify built candidate digests, packed manifest identities and detached
receipt counts, and evaluate the whole acceptance graph, run
`node ecosystem/scripts/certify.mjs --summary`. Review the full JSON report by
omitting `--summary`. A nonzero exit means at least one mission has open release
acceptance or missing evidence. Use `--artifact-check` in build verification to
check candidate archive bytes independently of release approval.
The final hosted acceptance step uses strict certification and exits nonzero
when any mission remains pending. Rebuild the blueprint ZIPs before updating the
local catalog when a blueprint source manifest changes.

## Try the expansion packages together

Start a disposable CMS with a fresh SQLite database and private extension inbox
and store. Use the [local CMS startup guide](../README.md) and set
`CMS_SITE_URL` to Journal's public origin, `http://127.0.0.1:4310`, before boot
if you want to preview its feeds and sitemap. Keep the CMS admin token in your
shell and Studio server configuration.

Build the versioned local ZIPs and create the private catalog:

```sh
for package in journal-theme redirect-manager content-blocks search; do
  npm --prefix "ecosystem/packages/$package" run package || exit
done
node ecosystem/scripts/prepare-local-catalog.mjs \
  ecosystem/packages/journal-theme/catalog-entry.json \
  ecosystem/packages/redirect-manager/catalog-entry.json \
  ecosystem/packages/content-blocks/catalog-entry.json \
  ecosystem/packages/search/catalog-entry.json
python3 -m http.server --bind 127.0.0.1 --directory ecosystem/dist/catalog 4376
```

Start Studio from the CMS Example `codex/cms-expansion-studio` review branch
with `CMS_EXTENSION_CATALOG_URL=http://127.0.0.1:4376/catalog.json`. Use the
[Studio startup and sign-in instructions](https://github.com/kujolang/cms-example/tree/codex/cms-expansion-studio#run-it)
for the same CMS. Browse **Themes** and **Plugins**. Select a catalog version,
download its ZIP and upload the file for that release. The adapter checks
the package identity and digest and passes both pins to CMS. A verified
catalog entry means its archive and local installation were checked. See the
mission ledger for runtime, compatibility and review coverage.

Retain the previously approved plugin ZIP, detached receipt and settings when
upgrading. Use guarded replacement with those values to restore the prior
archive while retaining the plugin's identity and activation.
Back up and restore separately managed connector data using that package's
documented procedure. Studio's **Check runtime** action probes only connectors
registered to the selected active plugin.

Follow [Journal's package guide](packages/journal-theme/README.md) to seed demo
content, preview it and activate the theme configuration. Edit a demo article
in Studio and refresh Journal. The live Journal check covers switching
registered themes while retaining content. For public serving, configure a
separate frontend listener or reverse proxy to point the public hostname at
the tested Journal instance.

Follow [Redirect Manager's guide](packages/redirect-manager/README.md) to run its
connector, configure the service URL and bearer, activate the plugin, import
fixture redirect rules and call the frontend fallback. Its `test:cms` script
checks these operations, connector health, discovery, request-bound approval,
a mutation receipt, deactivation and preserved rules. [Search](packages/search/README.md)
has a similar live connector check. [Content Blocks](packages/content-blocks/README.md)
renders the portable document in an explicitly integrated adapter.

To repeat catalog intake verification, place the ZIPs to verify in a single
directory and use a fresh local CMS:

```sh
node ecosystem/scripts/check-live-catalog.mjs \
  ecosystem/dist/catalog/catalog.json /path/to/local/zips \
  journal redirect_manager content_blocks search
```

The [verification report](evidence/verification-2026-12-09.md) links package,
compatibility and release evidence from the current work.

## Operate a blueprint and replace a plugin in Studio

Open **Blueprints** after configuring the trusted operator companion described
in the [Studio guide](https://github.com/kujolang/cms-example/tree/codex/cms-expansion-studio#blueprints).
Choose a blueprint, review dependency and content conflicts, and confirm
publication only in the intended disposable CMS. Reopen the public site from
the blueprint's versioned README and edit a published entry in Studio to
verify the live CMS connection. Keep the apply receipt with your site backup.

Use the [Agent-Operated Publication walkthrough](blueprints/agent-operated-publication/README.md)
to review scoped agent capabilities and an existing Factory run, approve a
draft with a separate reviewer, inspect protected revision evidence and schedule
delivery through the native CMS worker.

To change an installed plugin, prepare its pinned ZIP and the candidate
service at an approved address. Open **Replace or roll back** from the plugin
card. Verify the currently installed package, enter the candidate digest and
supply complete replacement settings when the schema or service URL changes.
CMS checks connector readiness and preserves the current installation if the
candidate fails. Use the retained previous archive, digest and settings to
recover. The same operation is available in the terminal.
[Guarded connector replacement](../docs/extensions.md#test-a-connector-replacement-and-recover).

The native component acceptance workflow runs from unpacked, verified ZIPs:

```sh
node --test ecosystem/scripts/verify-native-packages.mjs
```

### Studio plugin defaults

All 50 plugin ZIPs ship typed defaults for the Studio workspace. They control previews, report inputs and draft preparation. Service credentials, access control and live service policies remain separate. For a previous installation, replace the ZIP with its current 1.0.0 build. Retained settings override the new defaults. The settings endpoint returns the supported scalar fields and requires the latest revision when saving.

Run `node --test ecosystem/scripts/verify-{studio-settings,extension-settings,public-layouts}.test.mjs` with the local packages built. Run `node ecosystem/scripts/prepare-local-catalog.mjs --plugins --blueprints` to stage the catalog without publishing.

### Run the 50 plugin workflows

Use a disposable checkout with built plugin ZIPs, locked dependencies installed, the Kujo and RunLedger binaries on PATH, Python Playwright and Chromium. Set CHROME_BIN to the Chromium executable. Use a SQLite CLI with read-only WAL support. The runner expects the reviewed Dispatch and Publishing House Factory sibling checkouts, including the retained public Factory demo. Override DISPATCH_REPO and CMS_PUBLISHING_FACTORY_FIXTURE if needed.

Run `node ecosystem/scripts/verify-plugin-workflows.mjs` from the CMS root for each package in mission order and then the cross-package integrations. To isolate a failure, append plugin IDs such as `P14 P22 P48`. A filtered run omits cross-package suites. The runner connects the local package fixtures and treats skipped tests as failures.

These checks exercise disposable CMS users, stored state, browser actions and local service contracts. Payment, mail and editorial adapters use controlled fixtures. They cannot certify a hosted checkout, a remote inbox or a model account. Do not inject production credentials into the suite.

### Optional provider checks on macOS

Open `ecosystem/scripts/Kujo-CMS-Setup.command` in Terminal to enter a Stripe sandbox secret, a dedicated Resend sending key and your own Resend account email. Inputs are hidden. Return skips an entry and keeps its previous value. The helper only writes to macOS Keychain under the account `kujo-cms-test`, with service names `kujo-cms-test-stripe`, `kujo-cms-test-resend` and `kujo-cms-test-inbox`. Delete those items in Keychain Access and revoke the dedicated test keys when finished. Never enter production payment keys.

Run from the CMS repository with Node, Kujo, the connector dependencies and packaged ZIPs installed.

- `node ecosystem/scripts/provider-check.mjs status` checks local credential presence and format without printing values. This does not verify provider access.
- `node ecosystem/scripts/provider-check.mjs prepare` creates a disposable CMS, two test users, a $1 cart, inventory hold and local payment service. External checkout is disabled.
- `node ecosystem/scripts/provider-check.mjs stripe` uses the Stripe CLI in test mode to obtain a temporary listener secret, forwards checkout completion to loopback and opens the hosted test page. Complete it with Stripe test data within eight minutes. The test checks the signed event and Commerce settlement, then requests a sandbox refund. Inspect the sandbox dashboard before retrying an interrupted run.
- `node ecosystem/scripts/provider-check.mjs mail` sends one transactional test with the Newsletter adapter from onboarding@resend.dev to the stored account inbox. Check the matching subject in the inbox before recording delivery. No mailing list, campaign or domain setup is involved.
- `KUJO_CMS_LOCAL_QWEN=1 node --test ecosystem/scripts/verify-ai-editorial.test.mjs` runs Qwen 3.5 4B against a synthetic CMS draft. Install the local model in Ollama first. The check uses the Mac Ollama app's llama-server or LLAMA_SERVER, a private temporary key, a loopback port, constrained JSON and a CPU-specific timeout. It verifies access control, preflight, source quotation and preservation of the draft. It does not change the production provider or send content to a hosted model.

All external checks are opt-in. Do not put them in a general test job.
