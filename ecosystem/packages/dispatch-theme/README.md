# Dispatch for Kujo CMS

Dispatch is a reporting theme with a wide front page, breaking-news banner,
separate news desks, searchable story archive and individual reporter
profiles. It runs on Node.js 22.23.4+ and reads published content from Kujo CMS
1.2.1+. The frontend has no npm dependencies or required plugins.

## Preview

Start an isolated instance of CMS and set its `CMS_SITE_URL` to
`http://127.0.0.1:4313` so its syndicated links and WebMCP discovery reach
the public site. In this theme directory:

```sh
export CMS_BASE_URL=http://127.0.0.1:4200
export THEME_SITE_URL=http://127.0.0.1:4313
npm test
npm run dev
```

Set `CMS_API_TOKEN` in a separate import shell. Run `npm run seed` to
preview changes or `npm run seed -- --apply` to create missing articles,
pages and category terms on that loopback CMS. Existing slugs are
preserved. The demo is a fictional local paper. Do not keep the CMS bearer
in the public process.

## Reporting and configuration

Assign articles Category terms to organize desks. Dispatch picks the newest
featured item in its front-page window from `meta.featured: true`.
Set `meta.breaking: true` on an article for the breaking banner. The
active theme's `show_breaking` setting disables the banner. Add
`meta.cover_image`, `meta.cover_alt`, optional `meta.cover_credit` and
`meta.author_name` for lead photography and bylines. A public page whose
slug is `author-<id>` supplies the reporter profile. Titles, descriptions,
canonical URLs and social image use the normal CMS SEO fields.

Use the CMS header and footer menus, with links to `/sections`, `/archive`,
`/article/<slug>`, and `/page/<slug>` as needed. The archive lists the
latest 200 stories, paged by the `page_size` setting, and searches their
titles and excerpts. Author and section archives use that same limit for
their listing windows. The theme has no dependency on agent features;
fully authorized editorial publication and approval workflows live in
the CMS and connected plugins.

## Package, install and host

Use Python 3.9+ and `npm run package` to build the source ZIP and detached
`dist/release.json`. Validate the manifest and pinned release from the CMS
checkout, using its documented extension CLI. Supply the independently
approved SHA-256 in `CMS_EXTENSION_EXPECTED_SHA256` before
`theme:install-zip`. Preview with `npm start`, choose the package in
Studio and route the public site to the frontend process. Keep the previous
frontend deployment and the CMS backup available for recovery. The ZIP can
run from an extracted standalone directory without the original source
tree, and CMS does not execute code from the upload.

The server reads `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_HOST` (default
127.0.0.1), `THEME_PORT` (default 4313), and `THEME_WEBMCP` (set to
`false` when disabled in CMS). Use trusted ingress for TLS, rate limiting
and public media delivery. The public process does not accept a CMS bearer.

The original cover photograph is an illustrative fictional station scene
generated with built-in ImageGen using a photojournalistic commuter rail
prompt with a red train and public concourse. It is encoded as WebP.

Themes serve registered CMS raster media from canonical `/media/<object-key>` URLs. The adapter caps decoded images at 4 MiB and does not proxy arbitrary CMS or storage paths.
