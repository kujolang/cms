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
`method`. Commerce must report the order paid. Advance pending shipments
through packed, shipped and delivered using the current version. Supply a
tracking identifier at the shipped step. Use the private operator workflow to
select physical orders and obtain shipping labels. The connector does not
buy postage or contact carriers.

Use `npm test` and `npm run package` to verify and build the ZIP.
