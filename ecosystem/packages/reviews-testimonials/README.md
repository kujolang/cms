# Reviews & Testimonials

Collect genuine customer feedback, moderate reviews, and feature author-consented
testimonials on public collection pages. The standalone connector owns its own
SQLite database and works with any theme that links to the hosted collection
pages or embeds the public list through a server-side API adapter.

## Run and moderate locally

```sh
export REVIEWS_ADMIN_BEARER="$(openssl rand -hex 32)"
npm start
```

Visit `http://127.0.0.1:4334/admin`, enter the bearer, and create a collection
such as `roofing`. Share the resulting `/reviews/roofing` link with genuine
customers. Reviewers choose a public display name, provide a headline and
rating, write their review, and agree to publication. Testimonial permission
is separate and optional. The submission stays private until an operator
approves it. Operators can feature approved reviews on
`/testimonials/roofing` only when the reviewer granted permission.

Deploy one process and private SQLite database per site. Set `REVIEWS_ORIGIN`
to the canonical HTTPS origin when deploying behind trusted TLS ingress.
Restrict the operator workspace and operator API at that ingress. Retain
operator credentials only in protected runtime configuration. The browser
holds the bearer in memory for the current session and clears it on Lock.

The public renderer uses the original submitted text with HTML escaping.
Moderation changes status, and the service records state changes in local
moderation history. The service rate-limits submissions, checks their origin
and body shape, and discards honeypot submissions. It stores no IP addresses,
verified email addresses, or real payment details.

## Verify actual customer evidence

Verification is optional. Set `REVIEWS_EVIDENCE_URL` to a trusted HTTPS
verification service and `REVIEWS_EVIDENCE_BEARER` to a separate protected
credential. The trusted service must issue and validate codes against its own
completed transactions or appointments. This package has no code issuance
operation and no operator override for verified status.

The Reviews service sends a bounded POST request with
`{collection, token}` and the configured bearer. On valid evidence, return
HTTP 200 with `{valid:true, collection, issuer, reference}`. The collection
must match the request. The issuer is a stable lower-case key. The reference
is an opaque provider identifier for the genuine completed engagement, 8–128
letters, digits, underscores or hyphens. Return HTTP 404 for a code that does
not match current evidence. The request has a deadline, refuses redirects,
and sends no review text, rating, display name or other reviewer information.
The plugin keeps only a digest of issuer and reference to prevent reuse.
Never return a fabricated reference or treat a reviewer-provided ID as
verification by itself.

## Install with Kujo CMS

Run `npm test` and `npm run package`. Use the resulting versioned ZIP and
detached SHA-256 record. Validate the record with the CMS extension release
helper. Install the ZIP inactive in Studio or with
`scripts/cms-extensions.sh plugin:install-zip`. Configure `settings.service_url`
and set `CMS_PLUGIN_REVIEWS_TESTIMONIALS_BEARER` to the protected operator
bearer on the CMS service. Activate only after the provider's `GET /health`
reports ready. CMS can discover the authenticated
`plugin-reviews_testimonials/reviews-summary` Ability with
`admin.plugins`. It returns counts without review text or evidence.
The standalone operator controls remain available at the provider's
`/admin` origin. CMS deactivation stops its discovery and connector access
while independently deployed public hosting follows the site operator's
routing and shutdown controls.

## API

| Method and path | Behavior |
| --- | --- |
| GET `/health` | Return service and database readiness |
| GET `/reviews/:key` | Render the collection and submission form |
| GET `/testimonials/:key` | Render curated, consented testimonials |
| GET `/v1/reviews/:key`, `/v1/testimonials/:key` | Return approved public projections |
| POST `/v1/reviews/:key` | Submit `{author,title,body,rating,proof?,publishConsent,testimonialConsent,website:""}` |
| GET, POST `/v1/admin/collections` | List or create a `{key,label}` collection |
| GET `/v1/admin/inbox?status=pending&offset=0` | List private moderation records |
| POST `/v1/admin/inbox/:id` | Set `{status,testimonial,expected_revision}`. The browser sends the inbox revision and asks the operator to reload on conflict. Older API clients may omit it. |
| GET `/v1/admin/inbox/:id/history` | Read status and curation history |
| GET `/v1/admin/summary` | Read aggregate moderation counts |

All operator requests require `Authorization: Bearer ...`. Public pages
paginate at 12 records and the operator inbox at 25. Back up the private
SQLite file consistently before upgrades. The runtime uses schema version 1
and rejects a database from a newer runtime. Operator deactivation does not
delete reviews. Preserve consent and moderation history when recovering the
database. Apply your site retention policy to the database and backups.

## Verification

```sh
npm test
CHROME_BIN=/path/to/chrome npm run test:browser
npm run package
CMS_REPO=/path/to/cms npm run test:cms
```

The tests verify publication boundaries, testimonial consent, moderation
history, and a private loopback HTTPS evidence service with a locally trusted
certificate and fictional transaction fixture. Browser verification creates a
review and moderates it in disposable state. The CMS run uses a disposable
database and checks installation, activation, health, scoped Ability discovery
and deactivation.

Moderators can narrow the inbox by exact `collection`, boolean
`verified`/ `testimonial`, or `minimum_rating` (1–5). The protected
response returns `next_offset` when there are more matching reviews.

The public review and testimonial APIs return `next_offset` for the current collection and view. A null continuation with `truncated: true` indicates the API reached its supported offset ceiling.

### Collection styles

Choose **Collection styles** in the operator workspace to set a palette and
a grid or stacked layout for each collection. The public reviews and
testimonials pages share the saved appearance. The admin API accepts
`POST /v1/admin/collections/<key>/appearance` with an `expected_revision`,
`palette`, and `layout`. Reload the workspace if the server reports a revision
conflict. Author text, moderation, consent, and customer verification are
independent of appearance.
