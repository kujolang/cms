# Localization

Localization groups published translations in Kujo CMS. It resolves localized routes and switches, returns canonical and hreflang data, projects navigation menu keys, and generates an XML sitemap.

## Install

Run `npm run package` with `zip` available. Verify the archive against `dist/release.json`, upload the expected SHA-256 pinned ZIP through CMS Extensions, set the plugin's `service_url`, and activate it. Set `LOCALIZATION_CMS_ORIGIN` to the CMS API origin, `LOCALIZATION_SITE_ORIGIN` to the public HTTPS origin, and `LOCALIZATION_CONFIG` to a JSON file based on the included example. Set a fresh `LOCALIZATION_STATUS_BEARER` of at least 32 characters and configure the same value in the CMS server as `CMS_PLUGIN_LOCALIZATION_BEARER`. Start with `npm start`. The connector listens on loopback by default.

Route public `/lang/*` and a dedicated sitemap location, such as `/localized-sitemap.xml`, to the connector. Map the dedicated public sitemap location to the connector's `/sitemap.xml` and keep the native CMS sitemap working. Include the localized sitemap location in the site's sitemap index. CMS themes can call the JSON operations for their own rendering instead of serving the included plain-text article layout.

## Author translations

Set `meta.localization` on each CMS entry. Each translation of the same content type uses the same stable `group`. Its CMS slug can differ by locale. A locale definition provides a URL prefix, BCP 47 language tag, language label, optional menu key, optional text direction and explicit fallback. Locale prefixes and language tags must be unique and fallback links must be acyclic.

```json
{
  "localization": {
    "schema": "kujo.cms.localization/v1",
    "group": "coastal-walk",
    "locale": "fr"
  }
}
```

Use the normal CMS publishing workflow for every variant. Public routes load only published records, without a CMS session or API credential. A variant absent from the published set appears as `unavailable`. More than one published entry for the same content type, group and locale makes that locale ambiguous. Ambiguous variants are excluded and counted in the protected aggregate status operation. To omit a variant from hreflang and the localized sitemap while keeping its route, set `meta.seo.noindex` to `true`.

Operators can query a group's editorial status with a current CMS user
session as the bearer. The caller needs `cms.write`, or both
`entries.edit` and `entries.publish`. The response includes only the
requested group and each locale's state. Keep the editorial operation on
trusted operator ingress. Use the dedicated service bearer for aggregate
status only.

Optionally configure `LOCALIZATION_EDITORIAL_ORIGIN` with the trusted
Editorial Workflow connector origin for this same CMS. Localization
forwards the user's session there only to read the assignment for a
matching draft, and the connector applies its own assignment permissions.
A current review request or approval appears as `in_review` or `approved`
only when Editorial Workflow verifies the exact reviewed draft. A changed
draft, an unbound legacy review, or an assignment the caller cannot access
appears as `draft`.
Archived and scheduled variants appear as `unavailable`. When more than one draft or published row claims a locale, the protected response includes a `conflicts` array with each affected locale and its `drafts` and `published` counts. It does not include record IDs or text. The editorial
operation can inspect up to 1,000 entries of the requested content type.
Publish or change stages through CMS and Editorial Workflow. The
localization endpoint performs no writes.

## Routes

| Operation | Behavior |
| --- | --- |
| `GET /lang/fr/article/balade-cotiere` | Render the published variant with HTML language, canonical URL and alternate links. If the same slug is found in an explicit fallback locale, resolve its group and redirect to the selected variant's canonical path. |
| `GET /v1/resolve/fr/article/balade-cotiere?switch_to=en` | Resolve a route or switch to the linked variant with a different slug. Returns canonical, alternates, switches and locale availability. |
| `GET /v1/groups/article/coastal-walk?locale=fr-ca` | Resolve a known group with fallback. The canonical points to the actual published translation. |
| `GET /v1/editorial/groups/article/coastal-walk` | Return protected `unavailable`, `draft`, `in_review`, `approved`, or `published` states using the caller's CMS session. |
| `GET /v1/navigation/fr-ca` | Return the configured CMS menu key and effective locale, following the configured menu fallback. The theme owns menu rendering. |
| `GET /v1/seo/variants` | Return published, indexable CMS content keys and their canonical localized routes for SEO Toolkit. |
| `GET /sitemap.xml` | Return localized canonical URLs and alternate references, including `x-default` when an indexable default translation exists. |
| `GET /v1/status` | Return aggregate group, variant and rejected counts from a completed projection no older than 15 seconds, using the dedicated service bearer. |

The included HTML escapes the CMS body and renders it as paragraphs. Use the JSON projection from a theme when rich CMS body formatting is needed. Public routes refresh from CMS for each request, sharing only in-flight work. This connector supports up to 1,000 published entries and returns an unavailable response if it cannot finish the projection within that limit.

The private aggregate returns HTTP 503 with `Retry-After: 2` while its
first snapshot or an expired snapshot refreshes. This lets the native CMS
return from the connector call before handling the refresh. The aggregate
stores only counts. Public routes never use the stored aggregate.

Forward `HEAD` in addition to `GET` on the public `/lang/*` route if SEO
Toolkit will check localized links. The audit reads the SEO variants endpoint
from the configured connector origin.

Run `npm test` for package checks. Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` to verify the pinned ZIP and workflows against real CMS.

Group reads accept `exact=true` to require the requested translation and skip
the fallback chain. Locale definitions infer text direction unless explicitly
configured. Use `x_default` to select another default hreflang locale or
set it to null to omit the tag. Noindex variants remain available in the
language switcher and omit their hreflang links. Sitemap entries are URL-sorted.

Localized HTML checks the current entry before rendering indexability and alternates, including a change made between the list and detail reads.
