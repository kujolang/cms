# Events

Publish event schedules, venues, speakers and sessions through Kujo CMS. Attendees use their CMS identity sessions to reserve spaces. A protected SQLite store handles capacity, cancellations and attendance. Events with an external ticket link use that external registration flow.

## Install and connect

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached receipt with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>` from the CMS repository. Upload the ZIP using Studio or `scripts/cms-extensions.sh plugin:install-zip`. Configure `EVENTS_CMS_ORIGIN` and set a dedicated `EVENTS_STATUS_BEARER` of at least 32 characters. Run `npm start` to start the loopback connector on port 4329.

Set the installed plugin's `settings.service_url` to the connector origin and supply `CMS_PLUGIN_EVENTS_BEARER` to CMS with the matching status secret. Activate the plugin after checking readiness. The status credential only authorizes aggregate registration counts. CMS exposes that count as `plugin-events/events-status` with `admin.settings`. Host production traffic over TLS with private operator routes and appropriate ingress limits. Keep the database and connector tied to one CMS instance.

## Publish a schedule

Create the CMS content type `event` if the site does not already have it. Use [the event fixture](examples/event.json) with the regular CMS entry API. It begins as a draft. Edit and publish it using the CMS editorial workflow. The connector reads the CMS anonymously for event projections and exposes only whitelisted published metadata.

Store schedule information in `meta.event`. Use start/end timestamps with a time zone, a venue name and address, a positive capacity up to 10,000, optional speakers with stable IDs, and optional agenda sessions within the event. Include an HTTPS `ticket_url` for an external provider, or a `ticket_price` such as `{"amount_minor":2500,"currency":"USD"}` for first-party sandbox billing. Browse the public catalog at `/events` or the JSON data under `/v1/events`. Free registration is unavailable for either paid ticket mode.

## Registration and attendance

```sh
npm run --silent cli -- GET /v1/events
npm run --silent cli -- POST /v1/events/harbor-woodworking/registrations
npm run --silent cli -- GET /v1/me/registrations
npm run --silent cli -- POST /v1/registrations/<id>/cancel
```

Set `EVENTS_URL` if hosting somewhere other than loopback port 4329. Registration and cancellation require `CMS_SESSION_TOKEN` for the current attendee. A repeat registration returns the same active reservation, and capacity is checked in the same SQLite transaction as the new registration. A manager with `events.manage` can read the roster and record attendance with `{"present":true}` at `POST /v1/registrations/:id/attendance`. To undo attendance set `present:false`. Public responses do not reveal attendee IDs. The web catalog shows the schedule and ticket links; free registration uses the protected API or a trusted frontend adapter.

| Method and route | Operation |
| --- | --- |
| GET `/v1/events?from=...&until=...` | List published events overlapping a bounded window using ISO dates or timestamps with a time zone |
| GET `/v1/events/:slug` | Read one event, venue, speakers, agenda and availability |
| POST `/v1/events/:slug/registrations` | Reserve one place using the authenticated CMS identity |
| GET `/v1/me/registrations` | Read the user's registrations with optional `limit` (1–100) and `offset` (0–50,000). Follow `next_offset` for more history. |
| POST `/v1/registrations/:id/cancel` | Cancel the user's registration or perform a manager cancellation |
| POST `/v1/registrations/:id/attendance` | Record or undo attendance as an events manager |
| GET `/v1/admin/events/:entry_id/registrations?offset=0` | Read the protected roster |
| GET `/health`, GET `/v1/status` | Read service readiness or protected aggregate status |

The schedule lists up to 50 matching events from a bounded CMS scan and marks truncated results. Deactivation or unpublishing stops new registration. Existing sessions can still view their own reservations and cancel eligible free registrations. Existing registrations survive CMS content edits and package updates. Back up the private SQLite database using SQLite's backup operation. Keep the previous package and data snapshot together for rollback. Attendee notifications and a Studio events workspace remain separate.

## First-party sandbox tickets

Run a dedicated Payments instance with Events as `PAYMENTS_COMMERCE_ORIGIN`.
Set `PAYMENTS_COMMERCE_BEARER` to match Events' `EVENTS_PAYMENTS_SETTLEMENT_BEARER`,
and its checkout integration bearer to match `EVENTS_PAYMENTS_CHECKOUT_BEARER`.
Set `EVENTS_PAYMENTS_ORIGIN` to that service. Keep settlement, checkout,
status and Payments operator credentials distinct.

The signed-in attendee submits a stable UUID as `request_id` to
`POST /v1/events/:slug/checkout`. The gateway holds one place at the published
price for up to 30 minutes and returns the authorized Stripe test URL.
Retry the same UUID after a transport error. Only a Payments-verified receipt
confirms the registration. The owner can read `GET /v1/me/tickets/:id`.
Before confirming, Events checks that the event is still published,
first-party ticketing remains configured, and capacity allows the reservation.
A withdrawal, deactivation, capacity reduction, or expired hold that prevents
confirmation leaves the paid ticket in `payment_review` without a registration.
Use Payments' explicit operator refund action to cancel a paid ticket. A
confirmed full refund releases the place.

Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` to verify a disposable CMS fixture.

Events managers can narrow the private roster with `attendance=checked-in`, `attendance=awaiting` or `attendance=cancelled`. Filters apply before the existing offset, so check-in has its own bounded roster.

Managers can filter roster check-in work by registration time (`from` and `until` in epoch milliseconds) or by latest local ticket association (`tickets=paid|refunded|free`). New registrations record the current association even when a returning attendee reuses a registration ID. Older rows use stored paid or refunded ticket evidence when available. Set a bounded `limit` and follow `next_offset`. `summary=true` returns filtered attendance totals and `view=counts` skips individual attendee rows.

A paged operator response includes `truncated: true` when matches remain beyond the supported offset and `next_offset` is null. Narrow the filters to continue.

## Free event waitlist

Use a signed-in CMS session with POST /v1/me/events/{slug}/waitlist/join or /leave and GET /v1/me/events/{slug}/waitlist. The same paths work in the CLI. The account view reports only your position, expiry, current schedule, venue and whether the schedule changed since joining or registering. Check this view for updates. The connector does not send email.

Priority lasts 24 hours from joining or until the event starts, whichever comes first. After a cancellation, the earliest waiting accounts have first claim on available places. Submit the regular registration request to claim a place. Joining twice does not extend priority. Paid and externally ticketed events do not accept waitlist requests.
