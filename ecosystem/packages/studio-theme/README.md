# Studio for Kujo CMS

A professional portfolio with project narratives, work history, testimonials, services and public contact links. It runs on Node.js 22.23.4+ and reads published Kujo CMS 1.2.1+ content without npm dependencies.

## Preview and demo import

Start isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4329`.
Set `CMS_BASE_URL`, run `npm test`, then `npm run dev`. Visit port
4329. In a separate local import shell with a CMS administration
bearer, run `npm run seed` for preview and `npm run seed -- --apply`
to create missing fictional demo content. Existing slugs are preserved.

## Composing the website

Publish `project`, `service`, `experience`, `review` and `page`
entries. Use `page/studio-home` for the introduction. Project
`meta.cover_image`, `cover_alt`, and optional `gallery` of
`{src, alt, caption}` provide original imagery. Experience records use
`meta.period` for the displayed date range. Testimonials can use
`meta.reviewer_name`. Set `contact_url` for the public contact CTA
or `meta.contact_email` on a published page.
Portfolio and experience views paginate the most recent 200 entries.
The original case-study photograph shows a small publication on
a worktop. It was generated with built-in ImageGen and encoded as WebP.

The theme uses CMS header/footer menus, active settings and normal CMS
SEO fields. Managed raster media at canonical CMS paths is supported up to
4 MiB; use editorially approved HTTPS URLs for other images.

## Install and host

Run `npm run package` with Python 3.9+ to build a reproducible source ZIP
and detached metadata. Verify and install the pinned release through
the CMS package CLI or Studio. CMS activation selects its settings and
the public ingress independently routes to the reviewed `npm start`
frontend. Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default
4329), `THEME_HOST` (loopback) and optionally `THEME_WEBMCP=false`.
Keep the previous frontend and a CMS database backup for recovery.
The public frontend does not need an administration bearer.
