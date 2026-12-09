# Backstage for Kujo CMS

A responsive musician and label website serving releases, artist profiles,
tour announcements, music previews, merchandise, and press material. It
uses published Kujo CMS 1.2.1+ content and Node.js 22.23.4+ without npm
dependencies.

Start isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4320`. Set
`CMS_BASE_URL`, run `npm test` and `npm run dev`, and visit port 4320.
Set `CMS_API_TOKEN` only in a separate loopback demo-import shell and run
`npm run seed` for preview or `npm run seed -- --apply` for creation.
Existing slugs and menu entries are preserved.

Use the `artist`, `album`, `track`, `event`, `product` and `page`
content types. Optionally supply `page/backstage-home` as the homepage lead.
Associate album `meta.artist_slug` with an artist. Use `meta.album_slug`,
`track_number`, `duration_label` and an approved `audio_url` on tracks.
Audio uses native controls and a fallback link. The bundled track preview
was synthesized for this theme. The original stage photo was created with
built-in ImageGen and encoded in WebP. Other show, product and label
information is fictional.

Use `event_start`, `venue` and `tickets_url` on events. Use
`purchase_url` on products or albums and `download_url` on press pages.
Set theme `merch_url` and optional `newsletter_url` as needed. URLs
are safe same-origin paths or HTTPS destinations. The theme links to
trusted ticket, commerce and download services. Authorize purchases or
protected downloads through those services, which manage their own
customer identities and receipts. No purchase, booking or membership
is confirmed by visiting this website.

Use `npm run package` with Python 3.9+ for the source ZIP and detached
release metadata. Validate/install via a pinned CMS extension upload,
then select the theme in CMS and deploy its Node frontend separately.
Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4320),
`THEME_HOST` (default loopback) and optional `THEME_WEBMCP=false`.
Retain the prior frontend and a CMS backup for operator recovery.
Catalog lists are bounded to 200 entries per type. The public server
does not need CMS credentials.
