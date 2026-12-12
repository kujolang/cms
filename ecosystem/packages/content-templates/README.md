# Content Templates

Create a draft from a reusable CMS pattern without overwriting existing content. Templates live as reviewable `*.template.json` files. Teams can version and share these files independently of their site, which keeps draft creation auditable.

## Use a template

```sh
npm run --silent cli -- list examples
npm run --silent cli -- inspect examples/launch-page.template.json
npm run --silent cli -- render examples/launch-page.template.json examples/launch-inputs.json harbor-release
npm run --silent cli -- preview examples/launch-page.template.json examples/launch-inputs.json harbor-release
npm run --silent cli -- apply examples/launch-page.template.json examples/launch-inputs.json harbor-release <preview-signature>
```

`render` has no CMS access. `preview` checks for an existing entry and calculates the signature. `apply` creates a draft with a scoped `CMS_API_TOKEN` and `CMS_BASE_URL`. The optional signature checks that the generated draft matches the preview. A draft created from the same content and slug is reused. Conflicting existing entries are rejected. CMS create checks and an idempotency key protect concurrent attempts and retries. Publication is a separate CMS editorial action.

The package exports `prepareTemplate` and a server-only `createTemplateWorkflow` from `@kujolang/cms-content-templates/cms`. The workflow input is `{definition, inputs, slug, apply, expectedSignature}`. The `apply` flag defaults to false.

## Define a pattern

Copy [the release announcement](examples/launch-page.template.json). Give the template a key, release version, supported CMS content type and title. Add one or more sections with a heading and prose. Inputs support `text`, `integer`, `boolean` and `select`, with optional defaults. In source content, use a literal placeholder such as `{{product}}`. Substitution is single-pass, and only the declared names are accepted. A field value containing exactly one placeholder retains the input type.

Drafts have an ordinary body and may use an optional Content Blocks renderer for the generated heading and text blocks in `meta.blocks`. The package can create drafts without Content Blocks installed. It emits Markdown prose with escaped literal text. Use a renderer that handles Markdown safely. Static field defaults and input substitutions are ordinary entry metadata. Use typed Custom Fields validation in workflows where the destination model requires it. Keep secrets and personal operational data out of templates and public entry metadata.

## Install

Run `npm test` and `npm run package` with a supported Node runtime. The versioned ZIP and detached SHA-256 receipt are written to `dist/`. From the backend repository use `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`, then upload the ZIP in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>`. The local editing workflow uses its own scoped CMS credential.

For preview as a CMS Ability, set `TEMPLATE_BEARER` to a dedicated secret with at least 32 characters and start `npm start`. The connector listens on loopback port 4323. Configure its origin as the plugin `settings.service_url`, preserving the installed manifest and package receipt. Store the same connector credential as `CMS_PLUGIN_CONTENT_TEMPLATES_BEARER` in CMS's runtime environment. In production, use TLS and protected ingress. Activate the plugin after configuration and check connector readiness.

`GET /health` reports readiness. `POST /v1/preview` accepts `{definition,inputs,slug}` and requires the connector bearer. It returns `{valid:true,entry}` or `{valid:false,error}`. CMS exposes `plugin-content_templates/templates-preview` with `cms.write` and request-bound approval for POST. The connector has no CMS access. It performs no draft creation. Use the CLI or CMS-backed adapter with a scoped operator credential to create drafts.

The ZIP does not migrate CMS content. Upgrade by changing the template version and testing previews before use. Disabling the plugin stops CMS Ability discovery; removes no drafts; and leaves source patterns intact. Use `npm run package` then `CMS_REPO=/path/to/cms npm run test:cms` to verify the installation and draft workflow against a disposable CMS.

The `inspect` command prints the template version, target content type, input types, reviewed defaults and choices. An input without a default is required. Inspection reads the local file without contacting CMS or preparing a draft.

Text inputs accept length bounds; integer inputs accept value bounds.
Use the date input type for calendar values. A section may choose a
`heading_level` from 2 through 6 or show only when an input equals a typed
value through `when: {input, equals}`. At least one section must be included.

The CLI accepts regular template and input JSON files up to 128 KiB.

A reused entry reports `edited: true` if its prepared fields or template-owned metadata have changed since creation. The command retains the current editorial revision.
