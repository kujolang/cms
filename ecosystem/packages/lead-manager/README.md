# Lead Manager

Turn contact inquiries into CRM-linked leads. Store assignment, follow-up and notes privately while the CRM keeps the canonical contact identity. Lead Manager requires an active, separately installed CRM connector.

## Install and configure

Run `npm test` and `npm run package`. Verify the ZIP and detached release receipt using the CMS repository's `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload the ZIP in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>`.

Set `LEAD_CMS_ORIGIN`, `LEAD_CRM_ORIGIN`, and `LEAD_PUBLIC_ORIGIN` to your HTTPS origins. Loopback HTTP is supported for local development. Configure distinct credentials `LEAD_CRM_BEARER`, `LEAD_FORMS_BEARER`, `LEAD_STATUS_BEARER`, and `LEAD_RECEIPT_SECRET`, with at least 32 characters each. The CRM bearer must match CRM's private intake bearer. Configure CRM's intake source as `lead_manager`. Give CMS the status bearer as `CMS_PLUGIN_LEAD_MANAGER_BEARER`, set plugin `settings.service_url`, and activate the plugin. Start with `npm start`. The local port is 4327.

Keep private service routes behind TLS and controlled ingress, and restrict the contact form with your production rate limits. Use one lead database per site. The connector stores names and addresses in CRM through its dedicated intake contract. A lead stores the inquiry, source, CRM contact ID and activity. Treat inquiries and notes as personal data.

## Intake

Link to `GET /contact` on the configured lead service origin to show the built-in form. It requires an affirmative checkbox and sends a one-time request ID. JSON clients can post `{request_id,name,email,message,consent:true}` to the same path. Use a stable random UUID when retrying the same submission.

For a trusted server-side Forms adapter, post `{request_id,name,email,message,consent:true,consent_version,source}` to `/v1/integrations/forms` with the Forms bearer. Use the form submission UUID as `request_id`, the form key as `source`, and the consent disclosure version as `consent_version`. This endpoint accepts an explicit mapping. It does not read arbitrary forms or process a submission unless the adapter calls it. The Forms bearer cannot read leads or access CRM records.

Lead Manager keeps a private receipt while CRM confirms ingestion. On network failure, retry the original payload with the same request ID. CRM and Lead Manager both reject a changed payload for an existing request. Two different requests by the same address link to the same CRM contact without overwriting CRM ownership. Contact and lead ownership are configured independently.

## Operate

Use an actual CMS user session in `CMS_SESSION_TOKEN`, with any non-default origin in `LEAD_URL`. Set CMS role permissions `leads.read`, `leads.write` or `leads.manage`. Readers and writers see assigned leads. Managers can see the unassigned queue. Assigning a user also requires CMS user-directory access.

```sh
npm run --silent cli -- GET /v1/leads
npm run --silent cli -- GET '/v1/leads?due=true'
npm run --silent cli -- PATCH /v1/leads/42 change.json
```

A patch supplies `expected_version` and may include `owner_id`, `state`, `follow_up` as an ISO date, an ISO timestamp with a time zone, or null, and a private `note`. Leads can progress from new to qualified, contacted and won, or close as lost. Every change enters the private timeline. The CMS Ability `plugin-lead_manager/leads-status` requires `admin.settings` and exposes only aggregate lead and due counts.

Back up the private database with SQLite's backup facility. Preserve the receipt secret through upgrades and restore. Deactivation stops new intake and private operations while preserving records. The connector provides a public contact form, private API and CLI. A Studio workspace and outbound follow-up notifications are outside this release.

To verify real Lead Manager-to-CRM storage without external effects, build CRM's ZIP as well as this plugin's ZIP and run `CMS_REPO=/path/to/cms npm run test:cms`.

Lead lists accept `limit` from 1 to 100 and return an optional continuation cursor as `next_before`. Send that value as `before` with the same state and due filters. Newer leads do not shift an already visited page.

Lead operators can filter by `owner=CMS_ID|unassigned`, intake `source`, and a follow-up window (`follow_from` inclusive and `follow_until` exclusive, in epoch milliseconds). Use `missing_follow_up=true` to identify open leads without a next action. `summary=true` shows filtered state counts across the entire queue without expanding ownership.

Concurrent copies of the same intake request in a running connector share one CRM call and return the same existing lead receipt. Conflicting copies are rejected before delivery.
