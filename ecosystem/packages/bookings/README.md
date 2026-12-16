# Bookings

Offer staff services using local weekly hours and dated closures. The connector translates eligible times into UTC slots, reserves availability atomically, and provides customer cancellation links. Reservations and consent records stay in a private SQLite database.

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
| GET `/v1/admin/bookings?from=...&until=...` | List private reservations for a range up to 31 days using ISO dates or timestamps with a time zone |
| POST `/v1/admin/bookings/:id/cancel` | Cancel for a customer |
| POST `/v1/admin/retention` | Preview or redact up to 100 historical contacts. `more_available` indicates another batch remains. |
| GET `/health`, GET `/v1/status` | Public readiness and protected aggregate status |

Reuse the same UUID for the same request when retrying. The connector verifies the slot against current hours and uses a transaction to prevent conflicting staff reservations across services. Keep the cancellation link private. A link GET displays a confirmation form and is read-only. Form submission cancels the appointment if it has not started. Deactivation stops new bookings while retaining cancellation and protected operator access.

## Holidays and one-off closures

Add optional `closures` to the reviewed `BOOKING_CONFIG` JSON and restart the service to apply it.

```json
{
  "closures": [
    { "date": "2026-12-25" },
    { "date": "2026-12-24", "staff_id": "harper", "start": "13:00", "end": "17:00" },
    { "date": "2026-12-23", "service_id": "site-visit" }
  ]
}
```

Omit both IDs for a holiday covering all staff and services. Set one ID for a staff or service closure. Set both when only that staff member's offering of the named service is affected. Each date and time is interpreted in the relevant staff member's configured IANA time zone. Omit both times for an all-day closure. Timed closures require both times on a five-minute boundary, with `24:00` allowed as the end. For a closure spanning midnight, enter a window for each local date. The schedule accepts up to 366 entries.

An appointment ending at the start of a closure or starting at its end remains eligible. An appointment overlapping the closed interval is unavailable in the browser and rejected at booking, even if a visitor loaded an older slot list. Before deployment, review existing bookings for the affected dates under **Operator and recovery**. They retain their original state and cancellation links after applying a closure. Contact customers and cancel or rebook affected appointments individually when needed.

## Operator and recovery

Use a CMS session with `bookings.read` or `bookings.manage` in `CMS_SESSION_TOKEN`. Use `BOOKING_URL` for a custom connector origin.

```sh
npm run --silent cli -- GET '/v1/admin/bookings?from=2026-12-01&until=2027-01-01'
npm run --silent cli -- POST /v1/admin/retention retention.json
```

Retention accepts `{"days":90}` for a preview and `{"days":90,"apply":true}` for redaction of historical customer names and addresses. Keep the receipt secret and protected SQLite backup with your deployment. Exclude cancellation query strings from access logs. Back up the database with SQLite's backup facility and restore the previous application and data together if necessary. The connector records the confirmation and returns a cancellation link. Email delivery, external calendar sync and a Studio workspace are outside this release.

Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` for disposable live CMS verification.

The private booking list includes appointments that overlap the selected period, including appointments already in progress when it begins. Use `staff=STAFF_ID` and optionally `state=confirmed` or `state=cancelled` to narrow a shift handoff.

For shift handoffs, narrow the private list by `service` and staff `zone`, or choose `view=schedule` to omit customer details. Page with `limit` and `offset`. Use `summary=true` for the full filtered appointment count and confirmed minutes that overlap the selected shift.

A paged operator response includes `truncated: true` when matches remain beyond the supported offset and `next_offset` is null. Narrow the filters to continue.

## Customer changes

On /book visitors can enter an IANA time zone to compare their local date and time with staff availability. Keep both private receipt links. The move link offers a new slot with the same service and staff member. A move rechecks availability under the reservation lock and rejects a stale original start. A failed move leaves the appointment in place. The original cancellation link still works. Keep URL queries out of proxy logs. Forward both GET and POST on /reschedule to the bookings service.
