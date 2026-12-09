# Thread for Kujo CMS

Thread is a clothing storefront with editorial lookbooks, collections,
priced product pages, variants, size charts and a browser-local bag. It
runs as a Node.js 22.23.4+ frontend and reads published Kujo CMS 1.2.1+
content without npm dependencies.

Start a loopback CMS instance with `CMS_SITE_URL=http://127.0.0.1:4321`.
Set `CMS_BASE_URL`, run `npm test`, then `npm run dev`. Open port 4321.
Use a separate import shell with a CMS administration token, preview
with `npm run seed`, and create only missing demo rows with
`npm run seed -- --apply`. The fictional label sells nothing in demo mode.

Use `collection`, `lookbook`, `product` and `page` content types.
An optional `page/thread-home` supplies the home headline, intro and
cover. Product `meta.collection_slug` connects a product to its
collection. Lookbooks can link `collection_slug` or an explicit
`product_slugs` list. Set `meta.price_cents` to integer minor units and
theme `currency` to USD, CAD, EUR, or GBP. Publish variants as
`meta.variants: [{key, label, size, available, price_cents, checkout_url}]`.
Only approved variants with `available:true` and prices are added to the
browser's bag. Size charts use `meta.size_guide: [{size, chest, length}]`.

The bag is a device-local planning view with selected quantities and
estimated subtotals. It does not reserve inventory and does not send
cart contents to a server. Configure a trusted checkout URL on each
purchasable variant, or on a product without variants. Theme
`shop_url` and `account_url` can link to an approved connected store
and customer account provider. Checkout links travel to the operator's
store without sending private credentials or treating local state as
an authoritative order. Configure commerce, pricing, inventory,
fulfillment and customer accounts through the trusted service. The
theme itself initiates no real payment and receives no payment events.

Use `npm run package` (Python 3.9+) for an independent ZIP and detached
release record. Install the digest-pinned ZIP in CMS and operate its
frontend via a separate `npm start` preview and deployment. Defaults
use loopback port 4321. Configure `CMS_BASE_URL`, `THEME_SITE_URL`,
`THEME_HOST`, `THEME_PORT` and optional `THEME_WEBMCP=false` for your
environment. Retain the previous frontend and a CMS backup for recovery.
Archive listings paginate up to 200 published entries per type.

The workwear lookbook cover is original built-in ImageGen art from an
editorial photograph prompt with a charcoal chore jacket and wide-leg
trousers. The package ships the optimized WebP.
