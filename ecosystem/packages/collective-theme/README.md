# Collective for Kujo CMS

Collective is a membership-oriented publication with tier comparisons,
resource previews, public discussion topics, event pages and links into
a trusted member-account service. It needs Node.js 22.23.4+ and
Kujo CMS 1.2.1+, with no npm dependencies.

Start a separate CMS instance configured with
`CMS_SITE_URL=http://127.0.0.1:4323`. Set `CMS_BASE_URL`, run `npm test`
and `npm run dev`, and visit port 4323. In an import shell with the CMS
administration bearer, preview writes with `npm run seed` and apply with
`npm run seed -- --apply`. This creates the fictional Noteworthy Guild
and preserves existing slugs.

Create `membership_tier`, `resource`, `discussion`, `community_event`,
and `page` entries. Use `page/collective-home` for the homepage lead
and optional media. A tier supplies `meta.price_label`, a list of
`meta.benefits` and optional `meta.join_url`. Configure theme
`join_url`, `account_url` and `community_url` to the approved
membership destinations. Header and footer menus are supported, and
public directory views include up to 200 entries per type.

A public record can offer a members-only teaser using
`meta.requires_membership:true` or `meta.member_thread:true`.
Collective displays its title and excerpt with the link to the approved
member account or `meta.member_url`. Do not store private member content
or direct restricted file URLs in published CMS entries, because the
CMS public API also exposes them. Paid access, authentication,
subscription state, and private materials belong in the connected
membership backend. The public theme reads no bearer and never grants
membership from a browser redirect.

Run `npm run package` with Python 3.9+ for a ZIP and detached release
metadata. Verify the digest and activate its CMS package, then route
the public site to an independently previewed `npm start` process. Set
`CMS_BASE_URL`, `THEME_SITE_URL`, `THEME_PORT` (default 4323),
`THEME_HOST` (loopback), and optional `THEME_WEBMCP=false`. Keep the
prior public deploy and a CMS database backup for recovery.

The original image of a writing group meeting in a library is a
documentary-style built-in ImageGen asset encoded as WebP.
