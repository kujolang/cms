# Subscriptions

Subscriptions is a separate Kujo CMS connector for Stripe test-mode membership billing. It provides hosted recurring Checkout, subscription status, cancellation at the end of the period, same-currency and same-interval plan changes, renewal and failed-payment reconciliation, and synchronized access through Memberships. Checkout and subscription changes require a trusted operator or server. The public return page cannot grant membership access.

## Configure

Install locked dependencies with `npm ci`. Use supported Node with `node:sqlite`. Set values from `.env.example` and run `node --env-file=.env src/server.mjs`. Keep the SQLite volume private and run one connector process per database. All Stripe keys and provider responses must be test mode.

Configure plans from `fixtures/plans.json`. Each plan maps one immutable Stripe test-mode recurring Price to a Memberships tier. The integration verifies currency, exact integer minor units, billing interval, quantity and product shape. The sample price IDs are fixtures. For provider-hosted testing, create your own corresponding flat monthly or annual test-mode Prices in Stripe. The connector applies no trial, discount, usage, tax, multiple-item or consumption adjustment. An invoice with those shapes cannot extend access. Use a dedicated Stripe test account or sandbox and keep its webhook endpoint and signing secret scoped to Subscriptions.

Use a private HTTPS Memberships origin or loopback for local testing. Set `SUBSCRIPTIONS_MEMBERSHIPS_BEARER` to Memberships' `MEMBERSHIPS_SUBSCRIPTIONS_BEARER`. Enable paid tiers with that connector's `MEMBERSHIPS_SUBSCRIPTION_TIERS` and configure the corresponding active tiers in Memberships. Keep the operator and machine credentials separate. Use the same stable persistent stores across restarts and restore their state together. The entitlement bridge defers confirmation if the receiving service reports a revision ahead of the local record.

Configure Stripe API and webhook endpoint version `2025-08-27.basil`. Register `POST /webhooks/stripe` for `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`. Ingress can expose this webhook and `/checkout/return` while keeping operator routes private. A webhook first passes the locked Commerce Stripe signature verifier, then triggers retrieval of authoritative test-mode state. The current invoice must contain a matching Stripe PaymentIntent settlement for the complete approved current period to extend access. Older evidence cannot move the entitlement window back or restore a canceled subscription. A failed payment does not extend access. Memberships denies expired access automatically.

A plan change updates the Stripe Price without proration or changing the billing cycle. The prior paid tier expires on its original date. The new tier starts only after payment for a corresponding approved renewal period. Cancellation keeps previously paid access until the scheduled end. The confirmed cancellation clears only the subscription grant. Manual grants remain under Memberships control. Delivery stores a monotonic revision and retries unchanged after receiver failure on a signed replay or explicit reconciliation.

## Operate

Use `Authorization: Bearer $SUBSCRIPTIONS_ADMIN_BEARER` and `Content-Type: application/json` for private requests. The trusted caller verifies the CMS subject before starting Checkout and shares the returned hosted test URL with that subject. A member may have one current subscription or open Checkout attempt in this instance.

| Request | Body |
| --- | --- |
| `POST /v1/admin/checkout` | `{"subject":22,"plan":"silver-monthly","request_id":"<UUID>"}` |
| `GET /v1/admin/enrollments/<UUID>` | Read the current generation at the stable account and plan reference |
| `POST /v1/admin/enrollments/<UUID>/checkout` | `{"subject":22,"plan":"silver-monthly","generation":1}` |
| `GET /v1/admin/subscriptions/<UUID>` | The Checkout request UUID identifies the local subscription |
| `GET /v1/admin/pending-entitlements?offset=0` | Find unapplied Memberships revisions and their stored paid-through date. Use `next_offset` to continue. The read does not run reconciliation. |
| `POST /v1/admin/subscriptions/<UUID>/reconcile` | `{}` |
| `POST /v1/admin/subscriptions/<UUID>/change-plan` | `{"plan":"gold-monthly","request_id":"<new UUID>"}` |
| `POST /v1/admin/subscriptions/<UUID>/cancel` | `{"request_id":"<new UUID>"}` |

Retry a failed operation with its original request ID or enrollment generation. The enrollment route preserves an existing first checkout at the stable reference. It reserves the next generation only after the prior subscription reaches a terminal state and any entitlement revocation is delivered. Revocation failure requires webhook retry or operator reconciliation of that subscription. Each generation has its own provider checkout identity and Memberships source. A terminal source cannot regain access from late events.

If a provider operation remains unknown past the local 23-hour resend window, review its test record in Stripe before intervening. The member site adapters use the protected enrollment API for checkout and cancellation. Other deployments need a trusted caller. Backup and upgrade the billing database and adapter together. The SQLite migration preserves prior subscriptions and adds a generation ledger at schema version 2. Older runtimes reject this version.

## Install and verify

Run `npm run package` to produce a deterministic ZIP and detached digest report. Upload and activate the connector in CMS using `service_url`. Set `CMS_PLUGIN_SUBSCRIPTIONS_BEARER` to the operator bearer so the `plugin-subscriptions/subscriptions-summary` Ability can read aggregate state without customer records.

Run `npm test` for local HTTP and Stripe protocol fixtures. Run `MEMBERSHIPS_SOURCE=/path/to/memberships/src/server.mjs npm run test:memberships` to exercise the real Memberships service and protected content. With the package built, run `CMS_REPO=/path/to/cms npm run test:cms` for pinned install, activation, health, Ability and deactivation. The fixtures send no traffic to Stripe and move no money.

[Stripe Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Stripe subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks) · [Stripe subscription object](https://docs.stripe.com/api/subscriptions/object)

Filter the pending entitlement queue by `plan`, provider `state`,
`action=grant|revoke`, or exclusive expiry `before` (UTC ISO).
Use `order=expiring` to prioritize dated expirations ahead of
entries with no paid-through instant.

The service admits up to 128 active and waiting subscription operations in total, including requests for a single subscription. HTTP 503 leaves the caller free to retry the same operation.
