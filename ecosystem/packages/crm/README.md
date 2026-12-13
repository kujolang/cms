# CRM

Manage private contact, organization and communication records using CMS user sessions. CRM data stays in a dedicated SQLite database. CMS content, pages and public WebMCP do not receive contact records.

## Install

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached SHA-256 receipt with the CMS repo's `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload the ZIP in Studio or run `bash scripts/cms-extensions.sh plugin:install-zip <archive>`.

Set `CRM_CMS_ORIGIN` and three separate 32-character-or-longer secrets. Use `CRM_STATUS_BEARER` for aggregate health/status integration, `CRM_INGEST_BEARER` for your private intake integration, and `CRM_RECEIPT_SECRET` to authenticate replay receipts. Give the matching status secret to the CMS runtime as `CMS_PLUGIN_CRM_BEARER`. Set plugin `settings.service_url` to the connector origin and activate the plugin. Run `npm start`. The connector defaults to loopback port 4326. In production, require TLS and restricted ingress with request limits. Use one service and private database per CMS site.

## CRM permissions and activity

Send the person's CMS identity session as an operator bearer. The connector validates it with CMS, then enforces `crm.read`, `crm.write` or `crm.manage` permissions. Configure those permissions in CMS roles. Readers and writers see their owned contacts. Managers can see unassigned contacts and reassign records. Assigning to a different active user also needs CMS user-directory access to validate that identity. A service bearer cannot impersonate an operator. The CMS Ability `plugin-crm/crm-status` requires `admin.settings` and returns aggregate counts only.

```sh
npm run --silent cli -- GET /v1/contacts
npm run --silent cli -- POST /v1/organizations organization.json
npm run --silent cli -- POST /v1/contacts contact.json
npm run --silent cli -- PATCH /v1/contacts/42 change.json
npm run --silent cli -- POST /v1/contacts/42/activity activity.json
```

Configure `CRM_URL` and `CMS_SESSION_TOKEN` for CLI access. Create a contact with an email and name, optional tag slugs, and an optional `organization_id`. An organization uses a name and optional domain. Update requires `expected_version`, with optional name, tags, owner ID or organization ID. Activity requires `expected_version`, a kind of `note`, `call`, `email` or `meeting`, and `details`. Communication entries record activity and do not transmit messages. List contacts with an optional `tag` and `offset`. Contact details include the most recent 100 activity records.

## Consent intake contract

`POST /v1/integrations/intake` requires the dedicated `CRM_INGEST_BEARER` and an active CRM plugin. The service labels calls with the configured `CRM_INGEST_SOURCE` (default `lead_manager`). Send `{event_id,email,name,consent:true,consent_version}`, with a stable event UUID for retries. Returns `{contact_id,reused}`. Replaying the same event returns the existing contact. A different payload for the same event fails. Email is normalized for deduplication. When an address already exists, intake records consent without overwriting the contact's name, ownership or tags. The consent event records the affirmative form action and is not proof that the submitter owns the address.

Inbound integrations must collect and record opt-in before calling this private route. The intake credential cannot read contact details, and the status credential cannot create or modify anything.

## Recovery and retention

Use `POST /v1/retention` with `{"days":90}` as a CRM manager to preview a batch of up to 100 aged, unassigned contacts. Add `"apply":true` to remove that batch and its communication history. When `more_available` is true, eligible contacts remain beyond the current batch. Replay receipt tombstones remain to prevent old intake events from recreating deleted contacts. Keep the receipt secret across backups and upgrades. Back up using SQLite's backup facility. Deactivation stops CRM operations while keeping storage and installed settings. The connector provides a private API and CLI. A Studio CRM workspace is outside this release.

Run `npm run package` then `CMS_REPO=/path/to/cms npm run test:cms` for isolated integration verification.

Use `organization=ID` to review contacts for one organization. The filter can be combined with `tag` and uses the existing ownership scope and pagination.

The protected contacts list also supports literal `name`, `unassigned=true`, and repeated `tags` to require all selected tags. Set `limit` and use the returned `next_after` as `after`, or retain the existing offset. Request `summary=true` for the filtered contact count before pagination. All filters preserve the current owner's visibility.
