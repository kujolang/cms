# Custom Fields

Custom Fields adds typed metadata to Kujo CMS content. A content type records a versioned definition in `supports.custom_fields`. An entry stores its values in `meta.custom_fields`. Both are ordinary CMS data that can travel with content between themes.

## Install

Run `npm test` and `npm run package` with a supported Node runtime. The ZIP and detached release receipt appear in `dist/`. From the backend repository, verify the pair with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Install the ZIP in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>` with a scoped CMS administrator credential. Activate it through the installed plugin record after configuring any optional connector.

## Define fields

See [the listing example](examples/listing-fields.json). Use `npm run --silent cli -- definition examples/listing-fields.json` to check a definition. Supply it as `supports.custom_fields` when creating a content type with `POST /v1/content-types`. For an existing type, read its `supports_json`, merge in the definition and save the full `supports` object through `PATCH /v1/content-types/:id`. Preserve unrelated support flags. Before changing a deployed schema, validate sample existing and migrated values. Existing entries keep their original field data until a workflow explicitly updates them.

The supported types are `text`, `number`, `boolean`, `date`, `select`, `multi_select`, `media`, `relationship`, `group` and `repeater`. Each may declare a label and whether a value is required. Text uses character bounds, numbers use finite numeric bounds, selections use fixed unique choices, dates use calendar dates, and references store positive CMS IDs. Relationships declare the required CMS content type. Groups describe nested fields and repeaters describe bounded lists of groups. Unknown fields and failed constraints identify their field path.

## Preview and save

```sh
npm run --silent cli -- validate examples/listing-fields.json examples/listing-values.json
npm run --silent cli -- preview <model-id> <entry-id> examples/listing-values.json
npm run --silent cli -- apply <model-id> <entry-id> examples/listing-values.json <version-from-preview>
```

Set `CMS_BASE_URL` and a scoped `CMS_API_TOKEN` in the operator environment. The workflow loads the entry's configured type and checks media and related entry IDs through CMS. A published entry's relationships are resolved anonymously and must be published. Apply uses the CMS version check and revision mechanism, preserves unrelated metadata, and skips an unchanged write. Use the returned revision ID with the CMS's existing revision recovery procedures. There is no plugin database.

In a trusted server adapter, import `createFieldWorkflow` from `@kujolang/cms-custom-fields/cms`. Its input uses `entryId`, `contentTypeId`, `values`, optional `expectedVersion` and `apply` (default false). Schema-only clients can import `compileDefinition` or `validateFields` from the package. Use the workflow in every editor path where you require typed constraints. The CMS core's general entry API continues accepting arbitrary metadata. Studio field widgets and global CMS enforcement are outside this release.

Entry metadata may be public after publication. Use Custom Fields for publishable data and escape text when rendering. Resolve related records anonymously at render time, as the referenced record can be unpublished after validation. Media references follow the CMS media visibility contract.

## Optional validation connector

Start the connector with a distinct `FIELD_VALIDATION_BEARER` of at least 32 characters and `npm start`. It listens on loopback port 4322 by default. Host it on a protected network with TLS and ingress rate limits in production. Set the plugin's `settings.service_url` to that origin, preserving its installed config and receipts, and configure `CMS_PLUGIN_CUSTOM_FIELDS_BEARER` with the matching operational secret. Keep secrets out of manifests and browsers.

`GET /health` reports readiness. `POST /v1/validate` accepts `{definition, values}` with the connector bearer and returns either `{valid:true,references:<count>}` or `{valid:false,path,error}`. It checks schema and value shape, while the CMS-backed workflow checks reference eligibility. The CMS Ability is `plugin-custom_fields/fields-validate` and requires `cms.write` and the CMS request-bound approval for POST calls. It makes no content changes.

Reordering JSON object keys, including keys inside groups, does not write a new entry revision. Reordering repeater items or array choices is still an edit.

Stopping the connector or deactivating the plugin leaves content and definitions intact. Adapters and operator scripts remain opt-in and should be disabled separately. To test a clean install, closed-scope validation and versioned publication on a disposable CMS checkout, run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms`.

Field authors can enable `trim` for text, `integer` for numbers, inclusive
calendar `min` and `max` for dates, and `at_least_one` for groups. A repeater
can set `unique_by` to a scalar child key; each row must provide a distinct value.
These constraints are opt-in for each field definition.

Scheduled entries use the same public relationship checks as published entries.
Use a published target before scheduling a typed relationship through this workflow.
