# Practice for Kujo CMS

Practice is a public care-practice directory with services, providers, offices, patient resources and appointment destinations. It runs in a separate Node.js 22.23.4+ process and reads published content from Kujo CMS 1.2.1+ without npm dependencies.

## Preview

Start an isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4335`. Set `CMS_BASE_URL`, run `npm test` and `npm run dev`, then open port 4335. With a separately supplied development CMS bearer, run `npm run seed` to preview changes and `npm run seed -- --apply` to create the fictional entries. Existing slugs and menus are preserved.

## Content and settings

Create `provider`, `service`, `location`, `patient_resource`, and `page` entries. Optional `page/practice-home` supplies the homepage introduction. Profiles support `meta.specialty` and `meta.location_slug`. Locations can publish `address`, `hours`, `office_phone` and approved `directions_url`. Set the `appointment_url` setting or an entry’s `meta.action_url` to the appropriate approved practice system. The theme includes no generic patient form, does not collect medical or sensitive patient information, and does not serve account data.

Menu locations support the header and footer. Detail routes read public entries only, and archive views show up to 200 recent entries.

## Package and deploy

Run `npm run package` with Python 3.9+ for the independent package, including the reviewed shared runtime, and detached SHA-256 metadata. Validate and pin the archive before CMS installation. Activation selects its settings. Route the approved `npm start` preview in public ingress separately. Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4335), `THEME_HOST` (loopback), and optional `THEME_WEBMCP=false`. Retain the prior frontend and CMS backup for operator recovery. Do not supply an administration bearer to the public process.
