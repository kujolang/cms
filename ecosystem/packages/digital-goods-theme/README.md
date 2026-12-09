# Digital Goods for Kujo CMS

Independent utilities for focused work. The frontend uses Node.js 22.23.4+ and reads published content from Kujo CMS 1.2.1+.

## Preview and demo

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4343`. Set `CMS_BASE_URL`, run `npm test`, then `npm run dev` and open port 4343. Use `npm run seed` in a separate shell with the CMS administration token to preview the fictional demo entries. Add `-- --apply` to create missing entries. Existing slugs and menus are preserved.

## Content model

Publish `product` with the Commerce `digital` kind. Display `version`, `platforms`, `license` and `docs_url`. A `release_note` with `product_slug` and `version` links to the published product. Set `library_url` to your authenticated order library. Never put protected file names, paths or signed URLs in public CMS fields. Optional `page/digital-goods-home` supplies the lead. Lists search up to the latest 200 published entries of each type. Provide public image metadata to replace the original demo illustration.

## Commerce integration

Use the Commerce plugin's `kujo.cms.commerce.product/v1` object in `meta.commerce`, using USD, CAD, EUR or GBP with integer minor units. Account navigation uses `account_url`. Set the same-origin `checkout_path` to the trusted checkout application at your ingress. The browser cart posts a form field `cart` containing a JSON array of `{product, sku, quantity}` only. The checkout application must validate its session and browser request, parse and validate this bounded input, supply its own unpredictable order request UUID, send the authenticated order to Commerce, and initialize hosted Payments from the resulting reservation. Commerce resolves authoritative prices and stock. Until configured, checkout remains unavailable. Browser cart state stays on the device and does not reserve stock. The demo does not transact.

Use the Digital Downloads plugin behind the authenticated library. The library must resolve paid orders with protected file keys on the trusted server and stream private attachments without exposing CMS credentials. Never put private assets under the theme's `public` directory.

## Install and host

Build the independent source archive and detached digest with `npm run package` using Python 3.9+. Verify and pin the archive before uploading it to CMS. Activate it to select its configuration and run the theme independently via `npm start`. Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4343), `THEME_HOST` (loopback), and optionally `THEME_WEBMCP=false`. Keep private service routing and credentials at the operator's ingress. Retain the previous frontend and CMS backup for recovery.
