# Agency for Kujo CMS

A creative-agency site with a featured portfolio, structured case studies, services, staff and project inquiries. It runs on Node.js 22.23.4+ and reads published Kujo CMS 1.2.1+ content without npm dependencies.

## Preview and demo import

Start isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4328`.
Set `CMS_BASE_URL`, run `npm test`, then `npm run dev`. Visit port
4328. In a separate local import shell with a CMS administration
bearer, run `npm run seed` for preview and `npm run seed -- --apply`
to create missing fictional demo content. Existing slugs are preserved.

## Composing the website

Publish `case_study`, `service`, `team_member` and `page` entries.
Use `page/agency-home` for the homepage headline and introduction.
Case studies can declare `meta.featured`, `client`, `scope`, `year`,
`brief`, `approach`, and `outcomes`. Use `meta.cover_image`,
`cover_alt` and a `gallery` of `{src, alt, caption}` to illustrate the
work. Select `contact_url` in the active theme settings. A published
contact page can provide a public `meta.contact_email` link. The site
does not collect private project information itself. Listed collections
are limited to the most recent 200 published entries per type.
The original museum case-study photograph was generated using built-in
ImageGen and encoded as WebP.

The theme uses CMS header/footer menus, active settings and normal CMS
SEO fields. Managed raster media at canonical CMS paths is supported up to
4 MiB; use editorially approved HTTPS URLs for other images.

## Install and host

Run `npm run package` with Python 3.9+ to build a reproducible source ZIP
and detached metadata. Verify and install the pinned release through
the CMS package CLI or Studio. CMS activation selects its settings and
the public ingress independently routes to the reviewed `npm start`
frontend. Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default
4328), `THEME_HOST` (loopback) and optionally `THEME_WEBMCP=false`.
Keep the previous frontend and a CMS database backup for recovery.
The public frontend does not need an administration bearer.
