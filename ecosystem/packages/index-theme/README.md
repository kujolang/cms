# Index for Kujo CMS

A version-aware documentation theme with nested guides, search, code samples and related material. It runs in a separate Node.js 22.23.4+ frontend without npm
dependencies and reads published content from Kujo CMS 1.2.1+.

## Local preview

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4326`.
Set `CMS_BASE_URL`, run `npm test` and `npm run dev`, then visit port
4326. In a separate import shell with the local CMS token, run
`npm run seed` to preview changes and `npm run seed -- --apply` to create
missing records. Existing slugs and menus are preserved.

## Content and settings

Publish `document` and `page` entries. Use `page/index-home` for the
optional homepage lead. The `docs_version` theme setting controls the
preferred version. A document's `meta.version`, `parent_slug` and
numeric `order` organize the guide navigation. Set the document slug per
version, and use `meta.related_slugs` for a cross-reference list within
the same version. Each `meta.sections` record contains `heading`,
optional plain `body`, and optional escaped `code`. These headings form
the on-page table of contents. Search matches titles and excerpts among
up to 200 published guides. The demo tool Keel is fictional.

The code mark is the Tabler Icons 3.46.0 SVG shape sourced from the pinned
Kujo SiteKit distribution. Its MIT license ships beside the theme assets.

The theme reads CMS header and footer menus, active theme settings, and
ordinary SEO fields. Unknown or unpublished routes return a public 404.

## Standalone package

Run `npm run package` with Python 3.9+ to build the source ZIP and
detached SHA-256 receipt. Verify an approved artifact and use the CMS
extension CLI or Studio to install it and activate its configuration.
Preview and route the public site to the separate `npm start` process.
Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4326),
`THEME_HOST` (default loopback), and `THEME_WEBMCP` (set to `false` if
disabled in CMS). Keep the CMS administration bearer out of the public
process. Retain the older frontend and a CMS backup for recovery.
