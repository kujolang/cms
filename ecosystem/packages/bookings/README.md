# Bookings

Offer staff services using their local weekly opening hours. The connector translates eligible times into UTC slots, reserves availability atomically, and provides customer cancellation links. Reservations and consent records stay in a private SQLite database.

## Install and configure

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached release receipt with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>` in the CMS repository. Install through Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>`.

Start with [the example schedule](examples/schedule.json). It sets service durations, slot increments, staff qualifications, IANA time zones and non-overlapping weekly windows. Open hours and durations align to five-minute increments. You may configure a lead time and a horizon of up to 90 days. Set `BOOKING_CONFIG` to your reviewed schedule, `BOOKING_CMS_ORIGIN` to CMS, and `BOOKING_PUBLIC_ORIGIN` to the appointment service. Configure distinct `BOOKING_STATUS_BEARER` and `BOOKING_RECEIPT_SECRET` values of at least 32 characters, and set `BOOKING_CONSENT_VERSION` when your disclosure changes. Production origins require HTTPS. Use a protected ingress with rate limits.

Run `npm start`. The local service listens on port 4328, with a protected database at `.data/bookings.sqlite`. Set plugin `settings.service_url` to the connector origin, store the status bearer separately as `CMS_PLUGIN_BOOKINGS_BEARER`, activate the plugin, and check connector health. The CMS status Ability `plugin-bookings/bookings-status` requires `admin.settings` and exposes only an upcoming count.

## Schedule and reserve

Visit `/book` to choose a staff member, service, local date and time. The browser displays the offset, distinguishing fall-back times with the same wall-clock label. Appointments that cross a time-zone clock discontinuity are excluded. Existing reservations retain their staff ID, recorded time zone and exact interval after schedule changes. Keep staff IDs stable across configuration updates.

| Method and path | Operation |
| --- | --- |
| GET `/v1/services` | List service definitions and staff |
| GET `/v1/availability?service=...&staff=...&date=YYYY-MM-DD` | List candidate UTC intervals without customer details |
| POST `/v1/bookings` | Reserve `{request_id,service_id,staff_id,starts_at,customer,email,consent:true}` |
| GET or POST `/cancel` | Confirm cancellation using signed `id` and `token` |
| GET `/v1/admin/bookings?from=...&until=...` | List private reservations for a range up to 31 days |
| POST `/v1/admin/bookings/:id/cancel` | Cancel for a customer |
| POST `/v1/admin/retention` | Preview or apply historical contact redaction |
| GET `/health`, GET `/v1/status` | Public readiness and protected aggregate status |

Reuse the same UUID for the same request when retrying. The connector verifies the slot against current hours and uses a transaction to prevent conflicting staff reservations across services. Keep the cancellation link private. A link GET displays a confirmation form and is read-only. Form submission cancels the appointment if it has not started. Deactivation stops new bookings while retaining cancellation and protected operator access.

## Operator and recovery

Use a CMS session with `bookings.read` or `bookings.manage` in `CMS_SESSION_TOKEN`. Use `BOOKING_URL` for a custom connector origin.

```sh
npm run --silent cli -- GET '/v1/admin/bookings?from=2026-12-01&until=2027-01-01'
npm run --silent cli -- POST /v1/admin/retention retention.json
```

Retention accepts `{"days":90}` for a preview and `{"days":90,"apply":true}` for redaction of historical customer names and addresses. Keep the receipt secret and protected SQLite backup with your deployment. Exclude cancellation query strings from access logs. Back up the database with SQLite's backup facility and restore the previous application and data together if necessary. The connector records the confirmation and returns a cancellation link. Email delivery, external calendar sync and a Studio workspace are outside this release.

Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` for disposable live CMS verification.
