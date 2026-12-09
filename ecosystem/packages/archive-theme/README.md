# Archive for Kujo CMS

A photography portfolio that uses collections, individual image pages, and project notes from CMS. It runs in a separate Node.js 22.23.4+ frontend without npm
dependencies and reads published content from Kujo CMS 1.2.1+.

## Local preview

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4324`.
Set `CMS_BASE_URL`, run `npm test` and `npm run dev`, then visit port
4324. In a separate import shell with the local CMS token, run
`npm run seed` to preview changes and `npm run seed -- --apply` to create
missing records. Existing slugs and menus are preserved.

## Content and settings

Publish `photo_collection`, `photograph`, `project` and `page` entries.
Use `page/archive-home` for the lead copy and photograph. Photos link to a
collection through `meta.collection_slug` and to a project through
`meta.project_slug`, with numeric `display_order` for image navigation.
Use `meta.cover_image`, `cover_alt` and `cover_credit` for the
photograph and its accessible description. Optional `full_image` links to
a public original; `location` and `capture_notes` provide context.
Managed public CMS raster media can use `/media/<object-key>`, up to 4 MiB.
The Archive demo uses original generated aerial and close-up shoreline
photographs made with built-in ImageGen and optimized as WebP. Collection
and project listings include up to 200 published records per type.

The theme reads CMS header and footer menus, active theme settings, and
ordinary SEO fields. Unknown or unpublished routes return a public 404.

## Standalone package

Run `npm run package` with Python 3.9+ to build the source ZIP and
detached SHA-256 receipt. Verify an approved artifact and use the CMS
extension CLI or Studio to install it and activate its configuration.
Preview and route the public site to the separate `npm start` process.
Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4324),
`THEME_HOST` (default loopback), and `THEME_WEBMCP` (set to `false` if
disabled in CMS). Keep the CMS administration bearer out of the public
process. Retain the older frontend and a CMS backup for recovery.
