# Signal for Kujo CMS

Signal is a newsletter-first site for subscription links, dated issue archives and subscriber-edition previews. It runs in a standalone Node.js 22.23.4+ process without npm dependencies. It reads published content from Kujo CMS 1.2.1+.

## Preview

Start an isolated CMS instance with its site URL set to `http://127.0.0.1:4332`. Set `CMS_BASE_URL`, run `npm test` and then `npm run dev`. Open port 4332. In a separate local shell with the CMS administration bearer, preview the fictional demo with `npm run seed` and create missing entries with `npm run seed -- --apply`. Existing slugs and menus are preserved.

## Content and settings

Publish `issue` and `page` entries. A recent issue marked `meta.featured:true` appears as the lead edition. Set theme `newsletter_url` to the approved provider’s HTTPS signup URL or a same-origin `/subscribe` route. The destination handles consent and subscriber data. For paid issue previews use `meta.members_only:true` and `member_url` or the theme `member_url`. Publish only public teasers in CMS. Keep paid body text and media in the authenticated newsletter provider.

Configure the header and footer CMS menus and use the ordinary CMS SEO metadata. The newest 200 published entries per type are available in archive views. A public browser never receives a CMS bearer.

## Package and deploy

Run `npm run package` with Python 3.9+ to produce the standalone ZIP and detached digest. Verify and install the approved artifact with the CMS extension CLI or Studio. CMS activation selects the theme configuration. Route traffic to a separately previewed and verified `npm start` frontend. Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4332), `THEME_HOST` (default 127.0.0.1), and optional `THEME_WEBMCP=false`. Retain the previous frontend and CMS backup for operator recovery.
