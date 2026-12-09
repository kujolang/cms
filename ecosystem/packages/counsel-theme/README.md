# Counsel for Kujo CMS

Counsel is a law-firm publication with practice-area guides, attorney profiles, resource articles and consultation links. It runs in a separate Node.js 22.23.4+ process and reads published content from Kujo CMS 1.2.1+ without npm dependencies.

## Preview

Start an isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4334`. Set `CMS_BASE_URL`, run `npm test` and `npm run dev`, then open port 4334. With a separately supplied development CMS bearer, run `npm run seed` to preview changes and `npm run seed -- --apply` to create the fictional entries. Existing slugs and menus are preserved.

## Content and settings

Create `practice_area`, `attorney`, `article`, and `page` entries. Optional `page/counsel-home` supplies the home headline, introduction, and cover. Attorney `meta.practice_areas` lists associated practice-area slugs, `role` supplies a public title, and optional `office` supplies display information. Settings include `consultation_url` and `site_disclaimer`. Consultation links should point to the office’s approved intake channel. Fictional sample copy carries no jurisdiction-specific legal guidance. The arched-window illustration is original theme-owned SVG.

Menu locations support the header and footer. Detail routes read public entries only, and archive views show up to 200 recent entries.

## Package and deploy

Run `npm run package` with Python 3.9+ for the independent package, including the reviewed shared runtime, and detached SHA-256 metadata. Validate and pin the archive before CMS installation. Activation selects its settings. Route the approved `npm start` preview in public ingress separately. Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4334), `THEME_HOST` (loopback), and optional `THEME_WEBMCP=false`. Retain the prior frontend and CMS backup for operator recovery. Do not supply an administration bearer to the public process.
