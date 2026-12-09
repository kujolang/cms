# Byline for Kujo CMS

Byline is a personal author site with book collections, public excerpts, author reviews, biography and speaking dates. It runs in a standalone Node.js 22.23.4+ process without npm dependencies. It reads published content from Kujo CMS 1.2.1+.

## Preview

Start an isolated CMS instance with its site URL set to `http://127.0.0.1:4331`. Set `CMS_BASE_URL`, run `npm test` and then `npm run dev`. Open port 4331. In a separate local shell with the CMS administration bearer, preview the fictional demo with `npm run seed` and create missing entries with `npm run seed -- --apply`. Existing slugs and menus are preserved.

## Content and settings

Publish a `page/biography`, `book`, `review`, and `event` entries. A book may include `meta.book_excerpt`, `purchase_url`, `cover_image` and `cover_alt`. Associate reviews with a `meta.book_slug` and provide a public `reviewer_name`. Set `event_start`, `venue` and optional `tickets_url` for appearances. The optional theme `newsletter_url` can point to the approved Kujo Newsletter `/subscribe` route. The book illustration is original theme-owned SVG artwork.

Configure the header and footer CMS menus and use the ordinary CMS SEO metadata. The newest 200 published entries per type are available in archive views. A public browser never receives a CMS bearer.

## Package and deploy

Run `npm run package` with Python 3.9+ to produce the standalone ZIP and detached digest. Verify and install the approved artifact with the CMS extension CLI or Studio. CMS activation selects the theme configuration. Route traffic to a separately previewed and verified `npm start` frontend. Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4331), `THEME_HOST` (default 127.0.0.1), and optional `THEME_WEBMCP=false`. Retain the previous frontend and CMS backup for operator recovery.
