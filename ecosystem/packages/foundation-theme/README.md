# Foundation for Kujo CMS

A clear, service-first website for small firms that publish staff, reviews, locations and answers to common questions. It runs in a separate Node.js 22.23.4+ frontend without npm
dependencies and reads published content from Kujo CMS 1.2.1+.

## Local preview

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4327`.
Set `CMS_BASE_URL`, run `npm test` and `npm run dev`, then visit port
4327. In a separate import shell with the local CMS token, run
`npm run seed` to preview changes and `npm run seed -- --apply` to create
missing records. Existing slugs and menus are preserved.

## Content and settings

Publish `service`, `team_member`, `review`, `faq`, `location`
and `page` content types. Use `page/foundation-home` for an optional
lead headline and photograph. Set `meta.reviewer_name` for testimonials
and `meta.address`, `hours`, and optional `directions_url` for locations.
Set `contact_url` to a published page or an approved HTTPS form. An
optional public `meta.contact_email` displays a link on the contact page.
The theme itself collects no customer data. Directory views include up
to 200 published entries per type. The fictional workshop cover was
generated with built-in ImageGen and encoded in WebP.

The theme reads CMS header and footer menus, active theme settings, and
ordinary SEO fields. Unknown or unpublished routes return a public 404.

## Standalone package

Run `npm run package` with Python 3.9+ to build the source ZIP and
detached SHA-256 receipt. Verify an approved artifact and use the CMS
extension CLI or Studio to install it and activate its configuration.
Preview and route the public site to the separate `npm start` process.
Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4327),
`THEME_HOST` (default loopback), and `THEME_WEBMCP` (set to `false` if
disabled in CMS). Keep the CMS administration bearer out of the public
process. Retain the older frontend and a CMS backup for recovery.
