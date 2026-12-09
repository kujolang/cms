# Launchpad for Kujo CMS

Launchpad presents a software product as a responsive feature, integration,
use case, pricing, changelog and FAQ website. It reads anonymous published
entries from Kujo CMS 1.2.1+ and runs on Node.js 22.23.4+ without npm dependencies.

## Preview and import

Start an isolated CMS instance. Set its `CMS_SITE_URL` to
`http://127.0.0.1:4314` so sitemap and discovery links use the public frontend.
Set `CMS_BASE_URL` in this directory, then run `npm test` and `npm run dev`.
Open `http://127.0.0.1:4314/`. Supply `CMS_API_TOKEN` to a separate import
process, preview with `npm run seed` and apply with `npm run seed -- --apply`.
The importer creates missing content and preserves existing slugs. Demo
records describe a fictional software service and illustrative plans.

## Content and conversion links

Create the `feature`, `integration`, `use_case`, `plan`, and `faq` content
types. Use ordinary `article` entries for the changelog and `page` entries
for supporting copy. The optional `page/launchpad-home` supplies the hero
headline, introduction and cover. Use article and page `meta.cover_image`,
`meta.cover_alt` and normal CMS SEO metadata. CMS managed raster media at
`/media/<object-key>` is supported up to 4 MiB. Custom HTTPS media URLs can
also be used.

An active theme accepts `site_title`, `site_description`, `page_size`,
`cta_label` and `cta_url`. Choose a published CMS page or trusted HTTPS
conversion destination. A plan's `meta.price_label` is display text;
`meta.perks` is a list of plan benefits. Plans may override
`meta.cta_url` and `meta.cta_label`. The public theme offers conversion
links. A deployment that collects a lead, starts a checkout or tracks a
campaign uses a separately installed and configured integration. The CMS
header and footer menu slots can link to those services. Archive lists
use a view of up to 200 entries per content type.

## Package and host

Run `npm run package` with Python 3.9+ to build a reproducible source ZIP and
detached release metadata in `dist/`. Validate the manifest and install
the reviewed ZIP with the CMS package CLI. Set
`CMS_EXTENSION_EXPECTED_SHA256` from the detached receipt. Run `npm start`
to preview a separately extracted package and activate it in CMS to use
its configured settings. A public reverse proxy independently selects
the running site. Keep the CMS administration process and credentials
separate, use deployment ingress for TLS and limits, and keep the prior
frontend deployment and CMS backup for operator recovery.

The server uses `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default
4314), `THEME_HOST` (default 127.0.0.1) and `THEME_WEBMCP` (set to
`false` when CMS WebMCP is disabled). The public server does not need
the CMS administration bearer.

The demo's original instrumentation rack cover was generated with built-in
ImageGen from a studio photograph prompt for a dark blue technical workshop
with stainless hardware and an indicator light. The source is delivered in WebP.
