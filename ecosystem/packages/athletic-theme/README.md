# Athletic for Kujo CMS

Class, trainer and program directory. It runs on Node.js 22.23.4+ without npm dependencies and reads published content from Kujo CMS 1.2.1+.

## Preview and demo

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4340`. Set `CMS_BASE_URL` in this package, run `npm test`, then `npm run dev`. Open port 4340. In a separate local shell with the CMS administration token, preview the fictional entries with `npm run seed` and apply with `npm run seed -- --apply`. Existing slugs and menus are preserved.

## Content model

Publish `program`, `trainer`, `class_session`, `membership_tier` and `page` entries. Use `page/athletic-home` for the lead. Classes use `meta.session_start`, `studio`, `trainer_slug`, and optional `booking_url`. A membership entry can publish `price_label` and `join_url`. Configure theme `booking_url` and `memberships_url` to separately operated services. This site does not claim bookings, payments, or membership access from a public link.

Support includes published-only views, CMS header and footer menus, SEO metadata, public feeds and WebMCP discovery. Catalogs paginate the latest 200 entries per type.

## Install and host

Build the independent source archive and detached digest with `npm run package` using Python 3.9+. Verify and pin the artifact in CMS before uploading. Activate it to select its configuration and run a separate `npm start` preview. At deployment set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4340), `THEME_HOST` (loopback), and optional `THEME_WEBMCP=false`. Keep deployment routing and private service credentials at the operator’s ingress. Retain the previous frontend and a CMS backup for recovery.
