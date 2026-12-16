# Commerce

Commerce reads published CMS `product` entries with a `metadata.commerce` value matching `examples/product.json`. Use unique SKUs, three-letter currencies and integer minor-unit prices. The connector calculates totals from the current CMS product and stores a private copy of the ordered lines. Set initial inventory with version zero and use the current reported stock version for edits.

A stock operator can use `GET /v1/admin/stock?sku=SKU` to retrieve the
current available amount and edit version. The read reconciles expired
reservations first and returns 404 until a stock record exists.

Install the digest-pinned package with `scripts/cms-extensions.sh plugin:install-zip`, activate it in CMS and run `npm start` with these variables.

| Variable | Value |
| --- | --- |
| `CMS_ORIGIN` | Trusted CMS origin |
| `COMMERCE_DB` | Private durable SQLite file |
| `COMMERCE_PAYMENTS_BEARER` | Separate random secret shared only with the settlement connector |
| `COMMERCE_SHIPPING_BEARER` | Optional separate secret for Shipping to look up only order ID and state |
| `COMMERCE_AFFILIATES_BEARER` | Optional distinct affiliate order and commission base lookup secret |
| `COMMERCE_PORT` | Loopback listener port, 4291 by default |

`GET /v1/products` lists published products. A trusted site server exchanges the current CMS user session through the Authorization header to create a reservation with `POST /v1/orders`, list owned orders and cancel a held reservation. Use the same UUID request ID and cart to retry. The stock endpoint `POST /v1/admin/stock` requires the CMS settings permission. Reservations expire in thirty minutes. Order records contain CMS actor IDs and ordered lines.

Payments reads `GET /v1/integrations/orders/{id}`, binds the exact integer total and currency to a provider session, verifies settlement and calls `POST /v1/integrations/payments`. Commerce checks the total again and records idempotent payment receipts. If settlement arrives after inventory has been released, Commerce records `payment_review` for operator reconciliation. Keep the service behind a trusted server. Connectors continue accepting verified receipts after deactivation to reconcile existing orders. Fulfillment, shipping and tax are outside this connector.

Run `npm test` and `npm run package` under a supported Node version.


Payments sends verified successful refunds to `POST /v1/integrations/refunds`
using the same scoped service bearer. Commerce records each refund UUID and
provider refund reference once, validates its exact minor-unit amount and
currency against the paid balance, and projects cumulative `refunded_minor`
on the authenticated buyer's order. This does not restock items or change
shipping state. Digital Downloads uses that projection to deny a fully
refunded order while continuing to honor a partially refunded order.

### Quote with shipping, tax and a coupon

Enable `COMMERCE_ADVANCED_PRICING=true` and configure `SHIPPING_ORIGIN`,
`TAX_ORIGIN`, `DISCOUNTS_ORIGIN`, `TAX_BEARER`, the dedicated
`DISCOUNTS_INTEGRATION_BEARER` and `SHIPPING_TAX_CODE`. Commerce reads item
weights and tax classes from each published variant and calculates exact
totals from the three trusted services.

Post a cart with `checkout` country, optional region, shipping method and
optional coupon to `/v1/orders/quote`. Review the returned quote, then add
its fingerprint as `checkout.quote` and post the same cart and UUID to
`/v1/orders`. The payment connector sees a payable hold only after the
associated tax record and coupon redemption are verified. A retry uses the
durable pricing plan and the original request ID. A provider interruption
keeps the hold in `pricing_pending`; a rejected price releases the reserved
stock. Coupon usage accrues at checkout reservation after pricing confirmation.
A cancelled or expired hold does not restore a redeemed usage slot.

This connector applies coupons when all cart lines are eligible. Configure a
tax code for the shipping amount. The store does not collect a shipping address
or furnish postage. Keep any customer address in an authorized fulfillment
workflow.

Shipping uses the dedicated `COMMERCE_SHIPPING_BEARER` with
`GET /v1/integrations/fulfillment/ORDER_UUID`. The lookup returns order
state, whether archived evidence confirms physical items, the shipping
method stored in a confirmed quote and whether the order was fully
refunded. A checkout without a confirmed method cannot authorize an
automatic shipment. A legacy order with no physical-item evidence
returns an unknown value rather than consulting a mutable catalog.

A stock manager can omit `sku` to list inventory, optionally filtered by
`prefix` and inclusive `maximum` available units. Use `order=low_first`
to prioritize shortages. The response includes matching and zero-stock
totals and `next_offset` for pages of 25.

Before reporting or editing inventory, Commerce reconciles expired holds
for the selected SKU or family. Checkout does the same for cart SKUs.
Large expiry backlogs return a retryable error after releasing one batch,
so a stale stock total does not appear authoritative.

Product and buyer order lists include `next_offset` when another supported page exists. The catalog offset follows CMS rows before product validation, so follow it even when the page contains no qualified products. A null continuation with `truncated: true` indicates the supported offset ceiling.

### Verify the fulfillment handoff

Physical order creation in NODE_ENV=production requires a destination service.
Configure COMMERCE_FULFILLMENT_ORIGIN as its exact HTTPS origin and
COMMERCE_FULFILLMENT_BEARER as a dedicated credential. Configuring the service
also enables the check during development. Digital-only orders are unaffected.
Before reserving stock, Commerce requests GET /v1/destinations/ORDER_UUID.
The service must bind an immutable delivery address to that request ID and
reply with verified=true, matching order_id and numeric buyer_id, expires_at
in Unix milliseconds, and the quoted country and region for advanced pricing.
Keep addresses in the fulfillment system. Replayed orders use the stored order.
This check requires an operator-provided adapter and does not enable live payment.
