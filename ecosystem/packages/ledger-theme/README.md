# Ledger for Kujo CMS

Ledger is an accounting and advisory firm publication with client navigation, service and advisor profiles, resources and FAQs. It runs in a separate Node.js 22.23.4+ process and reads published content from Kujo CMS 1.2.1+ without npm dependencies.

## Preview

Start an isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4336`. Set `CMS_BASE_URL`, run `npm test` and `npm run dev`, then open port 4336. With a separately supplied development CMS bearer, run `npm run seed` to preview changes and `npm run seed -- --apply` to create the fictional entries. Existing slugs and menus are preserved.

## Content and settings

Create `service`, `advisor`, `article`, `faq`, and `page` entries. Optional `page/ledger-home` supplies the homepage headline and introduction. Advisor `meta.services` lists relevant service slugs, with public `role` and `focus` fields. Set the active theme’s `consultation_url` and route any sensitive record transfer through the operator’s approved secure service. The demo provides no individualized financial or tax advice.

Menu locations support the header and footer. Detail routes read public entries only, and archive views show up to 200 recent entries.

## Package and deploy

Run `npm run package` with Python 3.9+ for the independent package, including the reviewed shared runtime, and detached SHA-256 metadata. Validate and pin the archive before CMS installation. Activation selects its settings. Route the approved `npm start` preview in public ingress separately. Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4336), `THEME_HOST` (loopback), and optional `THEME_WEBMCP=false`. Retain the prior frontend and CMS backup for operator recovery. Do not supply an administration bearer to the public process.
