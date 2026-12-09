# Editorial for Kujo CMS

Editorial is a server-rendered magazine theme for illustrated cover stories,
issue collections, long-form essays and contributors. It reads anonymous,
published content from Kujo CMS 1.2.1+. Its Node.js 22.23.4+ frontend has no
npm dependencies or required plugins.

## Preview

Start an isolated instance of CMS. Configure its `CMS_SITE_URL` as
`http://127.0.0.1:4312` so published feeds, sitemaps and the WebMCP discovery
manifest link to the theme. In this theme directory:

```sh
export CMS_BASE_URL=http://127.0.0.1:4200
export THEME_SITE_URL=http://127.0.0.1:4312
npm test
npm run dev
```

Set `CMS_API_TOKEN` in a separate import shell. Run `npm run seed` to preview
demo writes or `npm run seed -- --apply` to create missing demo content on
that loopback CMS. The importer skips existing slugs and preserves their
data. The bundled example creates a fictional issue, three essays, two author
profiles and category terms. The frontend runtime never needs the bearer.

## Editorial content

The cover uses a recently published article with `meta.featured: true`.
Use `meta.cover_image` and `meta.cover_alt` on an article or issue to display
illustrative media. Images can be public HTTPS or site-relative URLs. Set
`meta.cover_credit` for a visible caption. Long-form body text follows the
portable CMS model, with blank lines forming paragraphs. Title, description,
canonical URL and social image use CMS SEO metadata.

Create the `issue` content type and publish issue entries. An article joins
an issue when its `meta.editorial_issue` equals the issue slug. Set
`meta.edition` on an issue to display a volume or issue number. Author
archives use article `author_id`, and public pages named `author-<id>`
supply the byline profile. Mark those pages `meta.featured_author: true` to
show them on the front page. The package supports the CMS category taxonomy
and header and footer menus. Main routes include `/issues`, `/issue/<slug>`,
`/article/<slug>`, `/author/<id>` and `/archive`.

Configure `site_title`, `site_description`, `page_size` and optional
`current_issue` and `newsletter_url` in the active theme settings. Set
`newsletter_url` to an approved HTTPS signup origin or a same-origin
relative route such as `/newsletter/subscribe`. The Subscribe navigation
link appears when a valid URL is configured. Archive and issue grouping
inspect the latest 200 articles and display a scope notice if that limit
is reached. Archive search matches titles and excerpts. This theme can run
without the optional editorial, newsletter, SEO, schema and search plugins.
Their integration and permissions are managed independently.

## Install and deploy

Run `npm run package` with Python 3.9+ to produce the ZIP and detached
`dist/release.json`. From the CMS checkout, validate the manifest and install
the approved ZIP with `scripts/cms-extensions.sh`. Set
`CMS_EXTENSION_EXPECTED_SHA256` to the receipt's SHA-256 and provide the
operator's CMS administration bearer in `CMS_API_TOKEN`. Preview the
frontend with `npm start`, select this theme in Studio and route public
requests to this process when ready. CMS activation alone selects package
settings. Keep Studio available on its separate host, and retain the
previous deployed frontend and database backup for operator recovery.

The server reads `THEME_PORT` (default 4312), `THEME_HOST` (default
127.0.0.1), `CMS_BASE_URL`, `THEME_SITE_URL`, and `THEME_WEBMCP` (set to
`false` when CMS WebMCP is disabled). Use a trusted ingress for TLS,
operational limits, access logs and media routing. Unzip the artifact
in a clean directory to run without the CMS source checkout present.
Theme code runs in its own Node process.

The original library cover was made with built-in ImageGen using an
editorial daylight photograph prompt with pale concrete, terracotta walls
and a circular opening. The deliverable is encoded as WebP.

Themes serve registered CMS raster media from canonical `/media/<object-key>` URLs. The adapter caps decoded images at 4 MiB and does not proxy arbitrary CMS or storage paths.
