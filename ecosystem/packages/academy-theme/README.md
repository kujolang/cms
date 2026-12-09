# Academy for Kujo CMS

Academy is a public course catalog and classroom theme with instructor
profiles, ordered lessons, local preview progress, and integration points
for enrollment and authenticated learning. It runs in a separate Node.js
22.23.4+ process and reads published Kujo CMS 1.2.1+ content.

Start an isolated CMS with `CMS_SITE_URL=http://127.0.0.1:4322`.
Set `CMS_BASE_URL` and run `npm test`, then `npm run dev`. Visit port
4322. Use `npm run seed` to preview demo writes and
`npm run seed -- --apply` in a separate shell with the local CMS
administration token to create missing entries. The importer preserves
existing slugs. The demo school and instructor are fictional.

Create `course`, `lesson`, `instructor` and `page` records. The
optional `page/academy-home` supplies the headline and cover. On a
course, `meta.instructor_slug` points to a published instructor;
optional `meta.enrollment_url` overrides the theme enrollment link.
Lessons belong to courses by `meta.course_slug`, order by integer
`meta.lesson_order`, and display `meta.lesson_minutes`. Course
catalog search matches titles and excerpts among the newest 200
published courses. Header and footer menu locations are supported.

A public lesson can be marked complete on the current browser. This
bespoke progress stays on that device; it does not grant permissions or
update a learner record. Publish only public-safe teasers in CMS for
restricted lessons. Set `meta.requires_enrollment:true` to render a
preview with a link to the trusted provider that actually evaluates
enrollment, identity, and access. Keep restricted bodies, private media,
and authoritative progress entirely in that authenticated provider.
Set `meta.entitlement_url`, theme `learning_url` or
`enrollment_url` to the provider path or HTTPS endpoint.

Run `npm run package` with Python 3.9+ for a standalone source ZIP and
detached release receipt. Verify the digest, install and activate
the manifest in CMS, and preview and deploy the `npm start` process
separately. Configure `CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT`
(default 4322), `THEME_HOST` (loopback) and optionally
`THEME_WEBMCP=false`. Keep the prior frontend and a CMS database backup
for recovery. Do not give the public theme a CMS administration bearer.

The original sketchbook photograph was made with built-in ImageGen and
encoded as WebP.
