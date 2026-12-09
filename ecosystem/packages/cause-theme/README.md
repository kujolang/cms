# Cause for Kujo CMS

Cause is a nonprofit theme with programs, public impact reports, fundraising
campaign progress, volunteer links and an events directory. It runs as a
separate Node.js 22.23.4+ frontend and reads published Kujo CMS 1.2.1+ content.

## Preview

Start an isolated CMS instance and set its `CMS_SITE_URL` to
`http://127.0.0.1:4317` so generated discoveries use the Cause origin.
Set `CMS_BASE_URL`, run `npm test`, and start the theme with
`npm run dev`. Open `http://127.0.0.1:4317/`. In a separate shell with a
local CMS administration bearer, preview the demo with `npm run seed`
or add the fictional Common Plot entries with `npm run seed -- --apply`.
The importer keeps existing slugs and content.

## Programs, giving and events

Create `program`, `impact_report`, `campaign` and `event` content
types. An optional `page/cause-home` supplies the hero headline,
description and cover. Use normal theme and CMS SEO fields. Create CMS
menus in the header or footer slots. Archive views paginate from the
latest 200 entries of each content type.

For campaigns, put integer minor-unit values in `meta.goal_cents` and
`meta.raised_cents`. Configure `currency` to USD, CAD, GBP, or EUR.
Displayed progress comes from that campaign record. Use a verified
donation integration and authoritative receipts before changing production
totals. Configure the site-level `donation_url` and `volunteer_url`, or
use an individual campaign's `meta.donation_url`. URLs can be safe
site-relative paths or trusted HTTPS destinations. Leaving donation URL
unset hides donation checkout links. The demo does not process payments.

Events use `meta.event_start` as an ISO timestamp, `meta.venue` and an
optional `meta.registration_url`. Upcoming events on the homepage exclude
dated events that ended before the current day. The full directory can
also show older events.

## Package and deploy

Run `npm run package` with Python 3.9+ for an independent source ZIP and
detached versioned receipt in `dist/`. Verify and install the approved
digest as part of the CMS extension lifecycle. Activate the theme for
its settings and preview a separate `npm start` process before routing
public traffic. Keep the previous frontend and CMS database backup for
operator recovery. Use a trusted ingress for TLS and traffic limits.
The public runtime needs no CMS bearer.

Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_HOST` (default 127.0.0.1),
`THEME_PORT` (default 4317) and optional `THEME_WEBMCP=false` when
CMS WebMCP is disabled. The original community-garden cover is a WebP
from a documentary-style built-in ImageGen prompt for neighbors sharing
a crate of vegetables in a fictional city garden.
