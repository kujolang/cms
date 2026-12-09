# Frequency for Kujo CMS

Frequency is a podcast network theme with show and host pages, playable episodes, transcripts and an RSS feed with audio enclosures. It runs in a standalone Node.js 22.23.4+ process without npm dependencies. It reads published content from Kujo CMS 1.2.1+.

## Preview

Start an isolated CMS instance with its site URL set to `http://127.0.0.1:4333`. Set `CMS_BASE_URL`, run `npm test` and then `npm run dev`. Open port 4333. In a separate local shell with the CMS administration bearer, preview the fictional demo with `npm run seed` and create missing entries with `npm run seed -- --apply`. Existing slugs and menus are preserved.

## Content and settings

Publish `show`, `episode`, `host` and `page` entries. Optional `page/frequency-home` provides the headline. Relate episodes using `meta.show_slug` and shows using `meta.host_slugs`. Supply an approved MP3 `meta.audio_url`, exact `audio_bytes`, and a `transcript` with public episode metadata. `/podcast.xml` publishes enclosures for up to 60 episodes with valid lengths and links. Sample spoken narration was generated locally and includes the corresponding transcript. The microphone illustration is original theme-owned SVG artwork.

Configure the header and footer CMS menus and use the ordinary CMS SEO metadata. The newest 200 published entries per type are available in archive views. A public browser never receives a CMS bearer.

## Package and deploy

Run `npm run package` with Python 3.9+ to produce the standalone ZIP and detached digest. Verify and install the approved artifact with the CMS extension CLI or Studio. CMS activation selects the theme configuration. Route traffic to a separately previewed and verified `npm start` frontend. Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4333), `THEME_HOST` (default 127.0.0.1), and optional `THEME_WEBMCP=false`. Retain the previous frontend and CMS backup for operator recovery.
