# Supply for Kujo CMS

Practical goods for field and workshop. The frontend uses Node.js 22.23.4+ and reads published content from Kujo CMS 1.2.1+.

## Preview and demo

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4341`. Set `CMS_BASE_URL`, run `npm test`, then `npm run dev` and open port 4341. Use `npm run seed` in a separate shell with the CMS administration token to preview the fictional demo entries. Add `-- --apply` to create missing entries. Existing slugs and menus are preserved.

## Content model

Publish `product` with a `commerce` record and optional `category` and `category_label`. Publish `product_category` records using the category slug. The catalog filters published products by category and search term. SKU selection, current displayed prices, the browser cart, and connected checkout navigation are available. Optional `page/supply-home` supplies the lead. Lists search up to the latest 200 published entries of each type. Provide public image metadata to replace the original demo illustration.

## Commerce integration

Use the Commerce plugin's `kujo.cms.commerce.product/v1` object in `meta.commerce`, using USD, CAD, EUR or GBP with integer minor units. Account navigation uses `account_url`. Set the same-origin `checkout_path` to the trusted checkout application at your ingress. The browser cart posts a form field `cart` containing a JSON array of `{product, sku, quantity}` only. The checkout application must validate its session and browser request, parse and validate this bounded input, supply its own unpredictable order request UUID, send the authenticated order to Commerce, and initialize hosted Payments from the resulting reservation. Commerce resolves authoritative prices and stock. Until configured, checkout remains unavailable. Browser cart state stays on the device and does not reserve stock. The demo does not transact.

## Install and host

Build the independent source archive and detached digest with `npm run package` using Python 3.9+. Verify and pin the archive before uploading it to CMS. Activate it to select its configuration and run the theme independently via `npm start`. Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4341), `THEME_HOST` (loopback), and optionally `THEME_WEBMCP=false`. Keep private service routing and credentials at the operator's ingress. Retain the previous frontend and CMS backup for recovery.
