# Venue for Kujo CMS

Performance and event venue publication. It runs on Node.js 22.23.4+ without npm dependencies and reads published content from Kujo CMS 1.2.1+.

## Preview and demo

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4339`. Set `CMS_BASE_URL` in this package, run `npm test`, then `npm run dev`. Open port 4339. In a separate local shell with the CMS administration token, preview the fictional entries with `npm run seed` and apply with `npm run seed -- --apply`. Existing slugs and menus are preserved.

## Content model

Publish `event`, `performer`, `speaker`, and `page` entries. Optional `page/venue-home` supplies the lead. Events use `meta.event_start`, `room`, `access_information`, and optional `tickets_url`; a published lineup is an array of `{kind: "performer" or "speaker", slug}`. The template shows event listings and links to a trusted tickets service, which retains authority over sales.

Support includes published-only views, CMS header and footer menus, SEO metadata, public feeds and WebMCP discovery. Catalogs paginate the latest 200 entries per type.

## Install and host

Build the independent source archive and detached digest with `npm run package` using Python 3.9+. Verify and pin the artifact in CMS before uploading. Activate it to select its configuration and run a separate `npm start` preview. At deployment set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4339), `THEME_HOST` (loopback), and optional `THEME_WEBMCP=false`. Keep deployment routing and private service credentials at the operator’s ingress. Retain the previous frontend and a CMS backup for recovery.

For each event, set time_zone to an IANA name such as America/Detroit. Missing or invalid zones display UTC. Set event_status to cancelled or sold_out to replace the ticket action with the same notice on the calendar and detail page. The site-wide box office remains available.
