# Market for Kujo CMS

Find independent food and goods vendors near you. The frontend uses Node.js 22.23.4+ and reads published content from Kujo CMS 1.2.1+.

## Preview and demo

Start an isolated CMS instance with `CMS_SITE_URL=http://127.0.0.1:4344`. Set `CMS_BASE_URL`, run `npm test`, then `npm run dev` and open port 4344. Use `npm run seed` in a separate shell with the CMS administration token to preview the fictional demo entries. Add `-- --apply` to create missing entries. Existing slugs and menus are preserved.

## Content model

Publish `vendor` and `product_listing` using `category` and `category_label`. Listings connect to published vendors by `vendor_slug`. Vendor profiles can carry `location`, `hours`, and an `inquiry_url` with a theme fallback. Market provides public discovery and inquiry links. It does not handle market-wide checkout, stock or settlement. Optional `page/market-home` supplies the lead. Lists search up to the latest 200 published entries of each type. Provide public image metadata to replace the original demo illustration.

## Install and host

Build the independent source archive and detached digest with `npm run package` using Python 3.9+. Verify and pin the archive before uploading it to CMS. Activate it to select its configuration and run the theme independently via `npm start`. Set `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4344), `THEME_HOST` (loopback), and optionally `THEME_WEBMCP=false`. Keep private service routing and credentials at the operator's ingress. Retain the previous frontend and CMS backup for recovery.
