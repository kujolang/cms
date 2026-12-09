# Journal for Kujo CMS

Journal is an independent personal-blog theme with a chronological archive, author profiles, categories, tags, search, and an uncluttered essay reader. It runs as a separate Node.js 22+ process and reads published articles and pages from CMS. It has no npm dependencies or required plugins.

## Preview and install locally

Start CMS with an isolated development database and an administration bearer. Set `CMS_SITE_URL` on CMS to Journal's public origin so generated feed, sitemap, and WebMCP links point to the frontend. From this package directory:

```sh
export CMS_BASE_URL=http://127.0.0.1:4200
export JOURNAL_SITE_URL=http://127.0.0.1:4310
npm ci
npm test
npm run build
npm run dev
```

Open `http://127.0.0.1:4310/`. Preview uses package defaults until Journal is the active CMS theme. To install a verified ZIP, set `CMS_ROOT` to the CMS checkout and supply `CMS_API_TOKEN` in the shell:

```sh
npm run package
export CMS_EXTENSION_EXPECTED_SHA256="$(awk '{print $1}' dist/cms-journal-theme-1.0.0.zip.sha256)"
bash "$CMS_ROOT/scripts/cms-extensions.sh" theme:validate kujo-theme.json
bash "$CMS_ROOT/scripts/cms-extensions.sh" theme:install-zip dist/cms-journal-theme-1.0.0.zip
```

Use the returned theme ID with `bash "$CMS_ROOT/scripts/cms-extensions.sh" theme:activate "$JOURNAL_THEME_ID"`. Studio administrators can also upload and activate the package in Themes. CMS activation selects the theme configuration. Route the public web origin to the Journal process separately and retain the previous frontend deployment for recovery. Studio can remain on its existing host.

The public server reads `CMS_BASE_URL`, `JOURNAL_SITE_URL`, `JOURNAL_HOST` (default `127.0.0.1`), `JOURNAL_PORT` (default `4310`), and `JOURNAL_WEBMCP` (set to `false` if disabled in CMS). Run `npm start` for a non-watching process. Use deployment ingress for TLS and request throttling. The public process requires no CMS bearer.

## Demo content and customization

Run `npm run seed` for an import preview and `npm run seed -- --apply` to create the demo entries and terms on a loopback CMS instance. The import requires `CMS_API_TOKEN` and preserves existing slugs and menus. It adds essays and a profile for fictional writer Mara Ellison. Add a header menu link to `/page/journal-about` if you want the demo About page visible in navigation.

Configure `site_title`, `site_description`, and `articles_per_page` in the active theme's settings. Assign CMS menus to the `header` and `footer` locations. Use `/archive`, `/article/<slug>`, and `/page/<slug>` for local navigation. Article `author_id` links to the author archive. A public CMS page named `author-<id>` supplies the profile heading and body. Optional article `meta.author_name` supplies a display name. Assign CMS category and tag terms to populate taxonomy archives.

Use a public HTTPS URL for `meta.cover_image` and a description for `meta.cover_alt`. The bundled demo cover is at `/assets/low-tide.webp`. Root-relative customer images need a public route on the Journal host. Empty cover fields select a text-only layout. Article bodies are rendered as escaped text, with blank lines creating paragraphs. SEO fields support title, description, canonical URL, and Open Graph image.

The search and taxonomy views scan the first 1,000 chronological articles through the portable delivery API and disclose when the scan reaches that limit. Search matches titles and excerpts. The main archive and author archives use CMS pagination.

## Art and screenshots

`public/low-tide.webp` is original cover art generated with the built-in ImageGen tool. The prompt described an analogue editorial photograph of a quiet tidal inlet with a wooden jetty, evergreen trees, and mist-covered hills. The WebP is resized for delivery. Preview screenshots are stored in `screenshots/`.

## Verification and packaging

`npm test` checks request routing, active settings, navigation, draft isolation, escaping, metadata, search, taxonomies, authors, discovery and error states. `npm run build` validates the executable server and source assets. `npm run package` uses Python 3.9+ to produce a deterministic source ZIP and detached SHA-256 file. Keep the digest alongside the versioned artifact for installation.

For the isolated live checks, run `npm run package` and then `CMS_REPO=/path/to/cms npm run test:cms`. The live check requires Kujo, Bash, cURL, jq, and OpenSSL.
