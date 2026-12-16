# Forms Builder

Forms Builder is an independently deployable Kujo CMS hybrid extension for
contact forms, service inquiries, and demo requests. It includes a visual
form editor, reusable templates, a public form renderer, and a private
moderation inbox. It works with any theme through a link to the published form.

## Start locally

Use a supported Node.js release from `package.json`. The package has no external
npm dependencies.

```sh
export FORMS_ADMIN_BEARER="$(openssl rand -hex 32)"
npm start
```

Open `http://127.0.0.1:4332/admin` on the same computer and enter the operator
bearer. Set `FORMS_ORIGIN` to the exact public origin and use trusted TLS ingress
before using the workspaces beyond loopback. The admin bearer remains in the
page's password field for the current session. Use **Lock** to clear it.
The operator interface and API are private, and only the authorized bearer can
load forms or their submissions. Configure ingress access controls for the
operator endpoints.

Choose **Service inquiry** and start with the template. Select **Published**,
then **Save form**. Open the published form link and choose **Quote** to expose
the required postal-code field. Choose **General question** to hide it. The
service checks visibility and required fields again before accepting the
response. Review the result under **Submission inbox** and apply a moderation
status. Repeat guest submissions trigger the service's rate limit.

The editor supports text, email, paragraph, select and checkbox fields.
Conditions can depend on an earlier select field or checkbox. Each save
creates a retained definition revision. Submissions reference the revision that
was active when they were accepted. Form edits reject stale revisions so
operators cannot overwrite concurrent edits silently. Public reads expose
only published field definitions and never expose submitted values.
Use **Preview current form** to try the current field conditions before saving
or publishing. Preview inputs have no submission action. To reuse a saved
form, enter a unique **New draft key** and choose **Duplicate as draft**. This
saves the current title and field layout under the new key at revision 1.
The copied form starts unpublished and has its own submissions, notifications
and integration mappings.

The template keys are `contact`, `service-inquiry`, and `demo-request`.
In local fixtures use a separate Forms Builder service and database per site.
Do not use the generic service to collect credentials or sensitive patient data.

## Form appearance

In the editor, open **Form styles and messages** to choose a palette, spacing,
and field layout. Set the submit label and success message in the same panel.
Preview uses the visitor controls and styles. Drag fields to reorder them or use
the move buttons. Authors can move conditional fields only after their source
fields and must clear dependent conditions before removing a source field.
Styles and messages travel with each form revision and duplicated draft.

## Register with CMS

Run `npm test` and `npm run package`. The versioned ZIP and detached SHA-256
receipt are in `dist/`. Verify the receipt with the CMS release helper and pass
its SHA-256 to the backend during upload. Install inactive in Studio or use
`scripts/cms-extensions.sh plugin:install-zip` from the CMS repository.

Configure `settings.service_url` in the stored plugin configuration. Set
`CMS_PLUGIN_FORMS_BUILDER_BEARER` to the provider's reporting bearer in
protected CMS configuration. Existing deployments can keep using the
administration bearer. Keep credentials outside the manifest and ZIP. Activate
the plugin when its provider responds successfully. The registered
`forms.summary` and `forms.overview` Abilities require `admin.plugins` and accept
an empty input. Their native paths are
`/v1/abilities/plugin-forms_builder/forms-summary/run` and
`/v1/abilities/plugin-forms_builder/forms-overview/run`. The standalone
operator workspace stays at the provider's `/admin` origin.

See `GET /health` for the SQLite readiness probe. An operator can place the
provider on a CMS-approved internal network with configured egress policy. The
public form host reads its own data store independently of CMS.

## Operator API and privacy

| Request | Purpose |
| --- | --- |
| GET `/v1/forms/:key` | Fetch a published definition |
| POST `/v1/forms/:key/submissions` | Send `{revision, values, website: ""}` |
| GET `/v1/admin/templates` | Fetch reusable templates |
| GET, POST `/v1/admin/forms` | List definitions or save `{key, revision, definition}` |
| GET `/v1/admin/forms/:key/revisions/:revision` | Inspect the exact saved field definitions behind an older submission. The operator inbox can load these labels on demand. Requires the full operator bearer. |
| GET `/v1/admin/summary` | Read site-wide form and pending submission totals |
| GET `/v1/admin/overview` | Read counts grouped by form |
| GET `/v1/admin/inbox?form=KEY&status=new&offset=0` | Read 25 submissions at a time |
| POST `/v1/admin/inbox/:id` | Set `{status}` to new, reviewed, spam or archived |
| POST `/v1/admin/inbox/:id/notify` | Retry notification with `{}` |
| POST `/v1/admin/prune` | Review `{apply:false}` or delete eligible records with `{apply:true}` |

All operator routes require `Authorization: Bearer ...`. Browser mutations
require the configured origin. Public submission limits cover request body,
field count, accepted values and remote connection rate. A hidden honeypot
discards automated submissions. The rate limiter uses the immediate connection
address in memory and never trusts forwarded client-IP headers. Set per-client
limits at your ingress when a proxy terminates all connections.

Set optional `FORMS_REPORTING_BEARER` to a separate random token of at least
32 characters. It authorizes the two aggregate GET requests only. The
administration bearer continues to authorize all operator routes.
`overview` returns `{items:[{key,revision,published,submissions,pending,notification_failures}]}`
in form-key order, including unpublished forms and forms with zero submissions.
`revision` and `published` reflect the current definition. Counts span retained
submissions across all revisions. `pending` counts status `new`.
`notification_failures` counts retained submissions whose latest recorded
delivery failed. A successful retry clears that failure from the count.
Neither report contains definitions, submission values or recipient data.

```sh
FORMS_URL=http://127.0.0.1:4332 npm run --silent cli -- overview
FORMS_URL=http://127.0.0.1:4332 npm run --silent cli -- summary
```

The CLI reads the reporting bearer from its environment and falls back to the
administration bearer when the reporting bearer is unset. It accepts a bare
HTTPS or loopback HTTP origin and prints JSON.

Responses are stored in a mode-`0600` SQLite database. Keep backups private.
`FORMS_RETENTION_DAYS` defaults to 90 and applies to spam and archived
responses. Preview the retained candidate count before authorizing a prune.
Submission records remain available when CMS integration is deactivated.
Back up the database separately with SQLite's backup operation before upgrading.

Set `FORMS_NOTIFY_URL` to a trusted HTTPS webhook and
`FORMS_NOTIFY_KEY` to a separate secret of at least 32 characters. The
`forms.submitted` event carries submission identity, form key, revision and
timestamp. The SHA-256 HMAC covers the exact JSON body and is sent in
`X-Kujo-Signature`, following the standalone Contact Form convention. Delivery
is bounded and records pending, sent or failed status. The operator may retry
pending and failed notifications. Deduplicate delivery with the
`Idempotency-Key`. Never send submitted values or mobile and email addresses
to the notification receiver.

The existing Contact Form remains a standalone option for contact-only
deployments. Forms Builder reuses its bearer, honeypot and signed notification
conventions. Its independent store preserves form revisions and typed values
for the visual builder.

## Verify the operator and CMS integration

Run `npm test` for isolated HTTP, database, validation, moderation, retention and
notification fixtures. Run `CHROME_BIN=/path/to/chrome npm run test:browser`
to exercise the visual editor, preview, draft duplication, conditional fields, public submission and
operator inbox in a disposable Chromium profile. After packaging, run
`CMS_REPO=/path/to/cms npm run test:cms` to verify manifest admission, pinned
ZIP installation, activation, connector health, the aggregate Abilities, scoped CLI and
deactivation in a private loopback CMS.

### Optional lead projection

A trusted first-party integration can read a specific eligible submission at
`GET /v1/integrations/leads/:id`. Configure a separate
`FORMS_INTEGRATION_BEARER` and supply `FORMS_LEAD_PROJECTION_FILE` to bind the
four field keys and exact consent wording version to each allowed form revision:

```json
{"property-inquiry":{"1":{"name":"name","email":"email","message":"message","consent":"consent","consent_version":"property_v1"}}}
```

The projection accepts only an affirmative consent value and pending or
reviewed responses. It returns the minimum Lead Manager fields, never the
rest of the submission. The bearer cannot access admin inbox or reports. Keep
the credential and file on the integration server. Update the mapping when
publishing a new form revision.

### Newsletter consent projection

Use a separate `FORMS_NEWSLETTER_BEARER` and a private JSON file selected by
`FORMS_NEWSLETTER_PROJECTION_FILE`. Map exact form revisions with an email
field, a dedicated unchecked newsletter consent checkbox, the consent
wording version, and its configured list. For example:

```json
{"letter-signup":{"1":{"email":"email","consent":"newsletter_consent","consent_version":"updates_v1","segment":"updates"}}}
```

Set the approved Forms notification URL to the Newsletter signed intake
endpoint for this flow. Notifications contain metadata only. Newsletter
uses its separate bearer to read the consented email projection at
`GET /v1/integrations/newsletter/:id`. Unmapped, declined, spam and archived
submissions have no projection. If also forwarding notifications to Lead
Manager, route the signed notification through your trusted dispatcher.

For inbox review, combine exact `notification` and `revision` filters with
an inclusive `from` and exclusive `before` canonical UTC timestamp.
The protected response includes `next_offset` for the next 25 matches.

The recorded delivery outcome stays sent if a slower concurrent notification attempt later fails. All attempts retain the same idempotency key.

### Embed a published form

Set FORMS_EMBED_ORIGIN to one exact parent origin such as https://www.example.org
without a path or trailing slash. Restart the service, select a published form
and copy the embed code into your trusted site template. Allow the form service
in the site's frame policy. The visitor submits directly to the forms service.
Framing stays disabled by default, on unpublished forms and on the admin UI.
Keep a direct form link for visitors whose browser blocks embedded pages.
