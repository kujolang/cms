# Newsletter

Collect confirmed newsletter subscriptions and schedule plain-text campaigns to selected lists. The connector keeps subscription state, consent version, campaign drafts, and delivery receipts in a private SQLite database.

## Install and start

Run `npm test` and `npm run package` with a supported Node runtime. Verify the versioned ZIP with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>` from the CMS repository. Upload it through Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>` with an extension administration credential.

Set `NEWSLETTER_CMS_ORIGIN` to your CMS backend and `NEWSLETTER_PUBLIC_ORIGIN` to the newsletter's public HTTPS origin. Configure a distinct `NEWSLETTER_ADMIN_BEARER` and `NEWSLETTER_LINK_SECRET` with at least 32 characters each. Keep the public signup, confirmation and unsubscribe paths on that newsletter origin. Configure `NEWSLETTER_SEGMENTS` as comma-separated slugs and `NEWSLETTER_CONSENT_VERSION` when the signup copy changes. The subscriber chooses a segment and explicitly consents.

Set `NEWSLETTER_PROVIDER=sandbox` and run `npm start`. This sandbox writes local email fixtures under `.data/newsletter-mail` with private permissions. Use fictional email addresses. Open the confirmation link in a fixture message and submit its form. The sandbox makes no email provider calls.

For a production connector, configure `NEWSLETTER_PROVIDER=resend`, `NEWSLETTER_RESEND_API_KEY`, a verified `NEWSLETTER_FROM` and `NEWSLETTER_POSTAL_ADDRESS`. Keep the connector API key server-side. Use protected ingress, TLS, and public request rate limits. Give the CMS plugin a `settings.service_url` for the protected connector. Configure `CMS_PLUGIN_NEWSLETTER_BEARER` to match the admin bearer in the connector, and then activate the plugin. CMS exposes aggregate status as `plugin-newsletter/newsletter-status` with `admin.settings`. Subscriber data and sending operations are not CMS Abilities.

## Campaigns

Write a campaign definition such as `{"subject":"Field notes for December","body":"Our next issue is ready.","segment":"general"}`. Set `NEWSLETTER_URL` and `NEWSLETTER_ADMIN_BEARER` in your operator environment.

```sh
npm run --silent cli -- subscribers general
npm run --silent cli -- draft campaign.json
npm run --silent cli -- preview <campaign-id>
npm run --silent cli -- schedule <campaign-id> <ISO-time>
npm run --silent cli -- report <campaign-id>
```

Use `all` to select all configured segments. Scheduling is an explicit operator action. The service snapshots confirmed subscriptions for that segment and checks each address's current consent before dispatch. The worker handles at most ten messages per pass. The default interval is 30 seconds. Set `NEWSLETTER_WORK_SECONDS=0` for explicit `npm run --silent cli -- work` invocations. A campaign is immutable after scheduling.

The protected `GET /v1/campaigns/:id/preview` returns the unscheduled draft text,
segment and current eligible count. Preview leaves the outbox untouched and
contains no subscriber addresses. Scheduling recomputes the audience.

| Method and path | Access | Operation |
| --- | --- | --- |
| GET or POST `/subscribe` | Public | Display signup form or request confirmation with `{email,segment,consent:true}` |
| GET or POST `/confirm` | Confirmation link | Display confirmation form or submit `{token}` |
| GET or POST `/unsubscribe` | Unsubscribe link | Display unsubscribe form or submit `{token}` |
| GET `/v1/subscribers` | Operator | List subscribers with optional `segment` and `offset` |
| POST `/v1/campaigns` | Operator | Create a campaign draft |
| POST `/v1/campaigns/:id/schedule` | Operator | Schedule a draft using `{at}` as an ISO timestamp with a time zone |
| GET `/v1/campaigns/:id` | Operator | Read job-state and verified provider outcome counts |
| POST `/v1/integrations/resend/webhook` | Resend signature | Receive `email.delivered` and `email.bounced` |
| POST `/v1/work` | Operator | Process one bounded due batch |
| GET `/health`, GET `/v1/status` | Public health, protected status | Read readiness or aggregate counts |

Confirmation expires after 24 hours. Link signatures are derived from a stable operational key and the subscriber's current consent generation. Keep the same key through upgrades and backup recovery so previously issued unsubscribe links remain usable. Confirmation and unsubscribe URLs carry tokens. Disable query-string logging for those routes and keep backup files and sandbox mail private.

## Forms Builder opt-in

Point the approved Forms notification destination at
`POST /v1/integrations/forms/submitted`. Configure `NEWSLETTER_FORMS_ORIGIN`,
`NEWSLETTER_FORMS_BEARER` and `NEWSLETTER_FORMS_NOTIFICATION_KEY`. The bearer
matches the Forms newsletter-only projection bearer. The signing key
matches the Forms notification key. Keep both distinct from Newsletter
operator and link secrets. Only submissions from mapped form revisions with
explicit consent and the current configured wording version can queue a
confirmation. Confirmation is required before campaign enrollment.

The webhook carries only metadata. The integration checks the signed
notification ID and exact Forms revision, then reads the eligible email
and segment over the protected projection. Retries are accepted for 24 hours.
An already accepted submission cannot resubscribe a reader after they
unsubscribe. Use the sandbox delivery provider in a disposable fixture.

## Resend delivery reporting

Dispatch assigns each message a stable idempotency key. Ambiguous failures are retried for at most 20 hours and at most three attempts, inside Resend's 24-hour idempotency period. Keep the sender and origin stable while jobs remain queued. Reported `deliveries.accepted` means Resend accepted the API request. [Resend send API](https://resend.com/docs/api-reference/emails/send-email), [Resend idempotency documentation](https://resend.com/docs/dashboard/emails/idempotency-keys).

To enable outcome reporting, register the dedicated webhook endpoint for
`email.delivered` and `email.bounced`, and configure
`NEWSLETTER_RESEND_WEBHOOK_SECRET` separately from the send API and other
Newsletter secrets. Forward raw bodies and Svix headers unchanged. A
verified delivery means the recipient's mail server accepted the message.
A bounce is a provider-reported rejection. The connector verifies the exact
body and request timestamp, then matches the provider's returned email ID
and single recipient. If an outcome arrives before the send receipt is
stored, Resend can retry the request. Previously accepted jobs can receive
outcomes after CMS deactivation. [Resend webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests), [Resend retry behavior](https://resend.com/docs/webhooks/retries-and-replays), [Resend single-recipient events](https://resend.com/changelog/webhook-event-visibility).

Operator reports expose aggregate `provider_outcomes.delivered` and
`provider_outcomes.bounced`. A campaign job contributes to at most one
count. The most recent verified provider outcome wins, with a bounce
winning ties. The database keeps only the selected outcome and timestamp
linked to the job. Raw webhook bodies and bounce diagnostics are discarded.
Outcomes do not change consent, unsubscribe readers, or send retries.
Open and click tracking is outside the connector's reporting contract.

Use one connector process per database. Back up SQLite through its backup facility. Switching package versions preserves subscribers and campaigns. Deactivation stops new signups and queue processing while keeping already-issued confirmation and unsubscribe links available. Stop the connector separately if ending service. Store no subscriber email addresses in package files or CMS configuration. Direct operator commands and public forms are provided. A CMS Studio campaign workspace is outside this release.

Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` for disposable CMS verification using a local Resend protocol fixture. It performs no external sends or account operations.

### Find campaigns

The protected `GET /v1/campaigns` reports subject, segment, state and schedule
without message bodies. Filter exact `segment` or `state`, or provide
an inclusive `since` UTC instant. Pass `next_offset` until it is null.
For a terminal review, run `npm run --silent cli -- campaigns general draft`.

Removing a configured segment stops new confirmations and queued sends
for that segment after restart. The all-segment audience includes only
currently enabled lists. Existing unsubscribe links remain available.

A send already in flight can record its result while its lease is active, even at the retry deadline. Custom delivery adapters return a receipt ID string or an object containing that ID. If a provider accepts a send and the local receipt write fails, recovery reuses the same message key.
