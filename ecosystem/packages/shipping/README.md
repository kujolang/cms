# Shipping

Configure country and region zones, currency-specific methods, weight bands,
base and per-kilogram prices, transit ranges and optional free shipping
thresholds. Use `examples/rates.json` as a fixture. Check rates before a
purchase, since a quote can change when the order or rate revision changes.

Register the pinned archive and activate the plugin. Run `npm start` with
`CMS_ORIGIN`, `COMMERCE_ORIGIN`, `COMMERCE_SHIPPING_BEARER`, the path
`SHIPPING_RATES`, and a private `SHIPPING_DB`. Enable the same dedicated
lookup secret in Commerce. The Shipping service listens on loopback port
4332 by default. A trusted store calculates parcel weight and subtotal from
its catalog and calls `POST /v1/quote`. The quote uses a destination country
and optional region. It does not need a street address or customer identity.

Fulfillment operators with a CMS session and `shipping.manage` can read or
update `/v1/shipments/ORDER_UUID`. To open a shipment, post its configured
`method`. Commerce must confirm physical items, payment with a remaining
balance and the exact shipping method recorded in the accepted checkout
quote. Advance pending shipments through packed, shipped and delivered
using the current version. Supply a tracking identifier at the shipped
step. Each mutation checks current Commerce evidence.

The private Commerce lookup is `GET /v1/integrations/fulfillment/ORDER_UUID`
with the dedicated bearer. It returns only `order_id`, `status`,
`has_physical_items`, `shipping_method` and `fully_refunded`. Older
confirmed checkout quotes can prove that a method was selected for a
physical order. Orders without enough checkout history require separate
operator handling. Existing shipment records remain readable. Shipping
labels and carrier postage are handled outside this connector.

Use `npm test` and `npm run package` to verify and build the ZIP.

Fulfillment operators can review a private work queue at `GET /v1/shipments?state=pending&offset=0`. Choose `pending`, `packed`, `shipped` or `delivered`, and follow `next_offset` for the next group of 50. Tracking identifiers stay on the individual shipment route.

The shipment queue also accepts `method`, inclusive `from` and exclusive `until` update times in epoch milliseconds, `order=oldest`, and `limit` from 1 to 50. Use `summary=true` for the total matching the filters before pagination.

A paged operator response includes `truncated: true` when matches remain beyond the supported offset and `next_offset` is null. Narrow the filters to continue.
