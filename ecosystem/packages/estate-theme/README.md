# Estate for Kujo CMS

Estate is a real estate site with a filterable property directory, listing
details and galleries, agent profiles and inquiry links. It is a separate
Node.js 22.23.4+ process that reads anonymous published content from Kujo CMS
1.2.1+, with no npm dependencies or required plugins.

## Preview

Start an isolated CMS instance and set its `CMS_SITE_URL` to
`http://127.0.0.1:4315` so published discoveries link to the frontend.
Set `CMS_BASE_URL` and then run `npm test` and `npm run dev`. Open
`http://127.0.0.1:4315/`. Supply `CMS_API_TOKEN` to a separate import
shell, use `npm run seed` to preview and `npm run seed -- --apply` to
create missing demo entries. Existing slugs and menus are preserved.
The demo's agents, addresses and listings are fictional.

## Property and agent content

Create the `property` and `agent` types. A `page/estate-home` entry can
supply the hero headline, introduction and cover. Property metadata:

- `location` and `property_type` are exact directory facets.
- `street_address` provides the optional street address.
- `beds`, `baths` and `sqft` are integers.
- `price_cents` is a non-negative integer in the active theme's currency.
- `featured` includes the listing among the recent front-page selections.
- `cover_image` and `cover_alt` describe cover media.
- `gallery` contains a bounded list of `{src, alt, caption}` records.
- `agent_slug` links to a published `agent` entry.
- `inquiry_url` optionally overrides the site inquiry destination.

Customize theme settings `site_title`, `site_description`, `page_size`,
`currency` (USD, CAD, GBP or EUR), `inquiry_label` and `inquiry_url`.
Set the URL to your approved forms, scheduling or listing inquiry process.
The theme supports a site-relative page or trusted HTTPS destination.
An agent or page may declare a public contact address as
`meta.contact_email`; the theme renders an email link and collects no
customer information itself. Directory filters apply to the newest 200
published properties. Agent and property views use published CMS records,
with site metadata and authenticated operations maintained by CMS.

Use CMS menus in the header/footer. Managed public raster media is available
under `/media/<object-key>` up to 4 MiB. Public media can also use HTTPS
storage URLs. The original demo exterior, interior and urban townhouse
photos were generated with the built-in ImageGen tool and encoded as WebP.

## Package and deploy

Run `npm run package` with Python 3.9+ for a reproducible source ZIP and
detached `dist/release.json`. Install the verified archive via the CMS
package API or CLI with the expected SHA-256 pin. Use the standalone
`npm start` process for preview and use CMS activation to select its
settings. Route public traffic through a trusted ingress after verifying
the preview. Keep the previous frontend deployment and CMS backup for
operator recovery.

Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_HOST` (default 127.0.0.1),
`THEME_PORT` (default 4315) and `THEME_WEBMCP` (set `false` if disabled
in CMS). Do not pass the CMS bearer into the public server.
