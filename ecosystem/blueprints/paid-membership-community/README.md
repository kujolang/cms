# Paid Membership Community

The fictional brand for this blueprint is **Commons Workshop**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Run the bundled site adapter to serve the theme and member pages on one
origin. Copy `member-site.example.json`, then set the origin and service
addresses, fixed plan, matching Memberships tier and Community group.
Configure the same site origin in Subscriptions so hosted checkout can
return to `/checkout/return`. Provide `B03_SUBSCRIPTION_BEARER`, the
Subscriptions operator credential, and a distinct private
`B03_REFERENCE_SECRET` of at least 32 URL-safe characters. Keep that
reference secret stable for this site. Run the adapter with Node 24 or later.

```sh
node runtime/member-site.mjs member-site.example.json
```

For the sandbox walkthrough, create a fixture user and issue a CMS
session through the existing identity API. Enter that session at
`/member/sign-in`. The site checks the CMS user before creating an opaque
HttpOnly cookie and checks the CMS session again on protected requests.
Production authentication and account provisioning remain responsibilities
of the site's identity service. Use HTTPS for a deployed member site.

`/member/join` starts checkout for the signed-in user and configured plan.
`/member/account` shows membership access and supports cancellation at
period end. Members can start discussions and reply at `/member/discussion`.
The account's profile form lets a member share a name and biography on
eligible discussion posts and withdraw them even after cancellation.
Discussion pages use Community's
live Memberships authorization. Keep private thread bodies in Community.
This assembly uses a stable enrollment reference per user and plan.
After a terminal subscription and recorded entitlement revocation,
the same member can start a new Checkout from the account page. Late
events for an older checkout cannot restore its access or change the
current enrollment. Use the matching Subscriptions package with this
archive. Local site sessions expire after 30 minutes and
are cleared on adapter restart. The acceptance fixture never sends a
request to Stripe.
