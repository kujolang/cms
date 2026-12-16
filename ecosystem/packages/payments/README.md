# Payments

A standalone Stripe test-mode Payments connector for Kujo CMS. Commerce owns
trusted checkout orders and stock holds. Payments owns provider sessions,
observations, test refunds and durable paid receipts. The hosted page belongs
to Stripe. The connector stores no card inputs, customer details or raw
provider events.

## Install and configure

Use a supported Node.js version from `package.json` and run `npm ci`. Set the
runtime values from `.env.example` in your service environment and start with
`npm start`. Configure a private Commerce HTTPS origin, or a loopback origin
when testing. The Payments service's Commerce credential is the same
`COMMERCE_PAYMENTS_BEARER` configured on the Commerce side. Create independent
incoming integration and operator credentials. Restrict the operator and
integration endpoints at ingress. TLS termination remains an operator
responsibility.

Supply a Stripe test-mode API key and a webhook signing secret from the test
endpoint. Startup rejects live API keys, and webhooks and Checkout responses
must also identify test mode. Set `PAYMENTS_SITE_URL` to the HTTPS origin of
the Payments service. Stripe's success and cancellation redirects point to a
read-only return page. Register `POST /webhooks/stripe` for Checkout completed,
asynchronous success or failure, and expiry events.

Use `npm run package` to create the versioned ZIP and detached SHA-256
metadata. Verify the archive record with the CMS extension release tool.
Register it inactive in Studio or with the CMS extension CLI
`plugin:install-zip`. Configure `settings.service_url` and provide
`CMS_PLUGIN_PAYMENTS_BEARER` with the operator bearer in the secured CMS
runtime. Activate after checking connector health. The CMS
`plugin-payments/payments-summary` Ability requires `admin.plugins` and
exposes aggregate counts.

## Private integration requests

| Request | Authentication | Purpose |
| --- | --- | --- |
| POST `/v1/integrations/checkout` | Integration bearer | Start a hosted session from `{order_id}` |
| GET `/v1/integrations/orders/:id` | Integration bearer | Read scoped session and payment status |
| POST `/v1/admin/reconcile` | Operator bearer | Retrieve current Stripe Checkout and retry its Commerce outbox with `{order_id}` |
| POST `/v1/admin/refunds` | Operator bearer | Reserve and submit a test refund with `{order_id,request_id,amount_minor}` |
| POST `/v1/admin/reconcile-refund` | Operator bearer | Retrieve a test refund with `{request_id}` |
| GET `/v1/admin/summary` | Operator bearer | Read aggregate reconciliation counts |
| GET `/v1/admin/reconciliation?offset=0` | Operator bearer | List unresolved payment/refund references from the local store. Use `next_offset` to continue. This read contacts no provider. |

A user-facing application authorizes its customer before calling the private
integration route. Payments retrieves the held order from Commerce and uses
its exact integer total and currency. The outgoing Stripe request uses a
provider idempotency key persisted before making the request. After a transport
failure, retry the same order or refund UUID within the 23-hour resend window.
After that window, reconcile manually before any further action.

Paid state requires a test-mode Checkout Session from Stripe that matches
the local order, Checkout identity, exact amount and currency. Signed webhook
delivery triggers current-state retrieval. Delayed unpaid observations cannot
downgrade an already paid order. The durable outbox sends Commerce an
immutable `{event_id,order_id,amount_minor,currency,status:"paid"}`.
A `payment_review` acknowledgment records evidence on a canceled or
expired hold for manual review. Fulfillment requires an independently
eligible paid Commerce order. This connector performs no fulfillment or
entitlement writes.

A test refund reserves exact minor units while awaiting Stripe. Use a unique
UUID for each authorized refund. Repeating the ID and inputs recovers the
original operation. A different order or amount conflicts. Reconciliation
updates the refund's provider state. A verified successful refund also
queues a durable Commerce receipt under the original refund UUID and Stripe
refund reference. The response reports `commerce_delivery` as `pending`
or `delivered`. Retry the original authorized refund request or reconcile
it again to deliver the same receipt after a receiver failure. Commerce
applies the verified total before Digital Downloads removes access on a full
refund. Older receivers without the refund endpoint leave delivery pending.

For event tickets, use a separate Payments instance with the Events
connector as its configured order receiver. The Events-held price is
authoritative and a signed, verified settlement receipt is what grants a
registration. Keep the event checkout, settlement and operator bearers
separate. Events rejects late settlement for capacity purposes, and
Payments records it for operator review. Event refunds use the same
explicit operator workflow and durable receipt protocol.
No tax, donation, affiliate, stock or shipping reversal is inferred.

## Adapter provenance and limits

The locked `@kujolang/commerce` 0.5.1 dependency supplies the seller-side
Stripe signature verifier and exact money validation. Commerce's catalog
Checkout adapter expects Price IDs. This connector builds the documented
inline Checkout Session request for a trusted computed order total so it can
retain the session ID and payment intent. It preserves the pinned seller
adapter's Stripe API version.

This release supports one-time Stripe test-mode Checkout and fixed monthly
Donations through a dedicated instance. For monthly giving, configure the
Donations connector as the order receiver, set
`PAYMENTS_RECURRING_DONATIONS=true`, and register `invoice.paid` on that
instance's signed webhook. The protected
`POST /v1/integrations/donation-checkout` route receives an `order_id` and
retrieves the approved terms before starting a subscription Checkout.

The webhook triggers retrieval of the exact provider invoice, associated
subscription and bound Checkout Session. An automatically collected
test invoice must match the monthly terms, non-overlapping billing period,
currency and full amount. The invoice-keyed outbox can deliver older invoices
after newer invoices and retries the exact same receipt. An operator can
retry a delivery or recover a missed event with
`POST /v1/admin/reconcile-donation-invoice` and `{invoice_id}`.
Keep the durable ledger when restarting or backing up the service. Enabling
monthly Donations adds invoice tables and sets the SQLite schema version to
2. Older runtimes reject that schema version.
Recurring refund adjustments, account management, Connect accounts, payouts,
disputes, automatic tax and production certification require separate workflows.

## Verification and recovery

~~~sh
npm ci
npm test
npm run package
CMS_REPO=/path/to/cms npm run test:cms
COMMERCE_SOURCE=/path/to/cms/ecosystem/packages/commerce/src/server.mjs npm run test:commerce
~~~

Tests use local Stripe protocol fixtures for signed events, response recovery,
refund limits and reconciliation. The Commerce test exercises the real seller
service against a fictional local CMS product and order. The CMS fixture
checks installation, activation, health and the scoped Ability. Fixture
verification uses no Stripe account credentials or remote money movement.

Protect the SQLite database and backups. Stop the service before restoring a
consistent backup with pending operations and event receipts. Reconcile
uncertain sessions and retry the paid outbox after restoring. CMS deactivation
removes the connector's discovery surface. Control the separately deployed
payment service through its ingress and process manager.

[Stripe Checkout creation](https://docs.stripe.com/api/checkout/sessions/create) ·
[Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment?ui=full-page) ·
[Stripe webhook signature handling](https://docs.stripe.com/events/manage-webhook-endpoints) ·
[Stripe partial refunds](https://docs.stripe.com/api/refunds/create)

Narrow the reconciliation queue using `kind`, exact `order_id`,
`delivery`, or an exclusive UTC `before` timestamp. Use `order=latest`
to reverse the default age order. These reads use persisted local state
and do not contact the payment provider.

Once a checkout records a payment intent, later observations must match
that reference so refunds stay bound to the original settled payment.

A succeeded refund remains pending in the local outbox until Commerce acknowledges the original payment. Reconciliation then delivers the same refund receipt.

An operator can POST an order_id to /v1/admin/compare to read the current Stripe test Checkout and compare status and payment intent without updating the ledger, calling Commerce or issuing a refund. A mismatch requires review. Use the separate reconciliation operation to apply observations.
