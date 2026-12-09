# Tradesman for Kujo CMS

Tradesman is a home-services theme with a direct phone and quote path, a
service-area directory, project galleries and testimonials. It runs as a
separate Node.js 22.23.4+ process and reads anonymous, published Kujo CMS
1.2.1+ entries without npm dependencies.

## Preview and demo

Start an isolated CMS instance and set its `CMS_SITE_URL` to
`http://127.0.0.1:4316` so CMS labels public routes correctly. Set
`CMS_BASE_URL`, then run `npm test` and `npm run dev` in this package.
Open `http://127.0.0.1:4316/`. In a separate shell with the local CMS
administration bearer, use `npm run seed` to preview and
`npm run seed -- --apply` to add the fictional Tidelock Plumbing fixtures.
The importer preserves existing entries with matching slugs.

Create the `service`, `service_area`, `project` and `review` content
types. Use `page/tradesman-home` to supply the optional hero headline,
summary and cover. Use `meta.cover_image` and `meta.cover_alt` for project
photographs, `meta.gallery` for a collection of
`{src, alt, caption}` records, and `meta.reviewer_name` to credit a
published testimonial. Configure header and footer menus as needed.
Views inspect up to 200 recent entries per collection.

Configure `service_phone` for the direct call link. Set `quote_url`
and optionally `booking_url` to a trusted local or HTTPS destination.
A site owner can point these links to separately deployed form and booking
extensions. The demo request page sends no forms and schedules no
appointments. The public frontend never receives the CMS administration bearer.

## Package and deployment

Run `npm run package` with Python 3.9+ to generate the self-contained ZIP
and detached receipt in `dist/`. Install the digest-pinned ZIP through
the CMS extension CLI or a compatible upload adapter. Use Studio to select
the theme and configure settings, then route public requests to a separately
previewed `npm start` process. Keep the older public deploy and a CMS backup
available for operator recovery.

Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_HOST` (default
127.0.0.1), `THEME_PORT` (default 4316) and `THEME_WEBMCP` (disable if
CMS WebMCP is off). Use ingress for TLS, traffic limits and public routing.
The standalone ZIP bundles the frontend runtime. CMS verifies the file
without executing the code.

Original WebP demo photos depict a technician working on copper pipe and
a completed accessible manifold. They were generated with built-in ImageGen
from documentary-style residential plumbing photography prompts.
