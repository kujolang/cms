# Commerce

Commerce reads published CMS `product` entries with a `metadata.commerce` value matching `examples/product.json`. Use unique SKUs, three-letter currencies and integer minor-unit prices. The connector calculates totals from the current CMS product and stores a private copy of the ordered lines. Set initial inventory with version zero and use the current reported stock version for edits.

Install the digest-pinned package with `scripts/cms-extensions.sh plugin:install-zip`, activate it in CMS and run `npm start` with these variables.

| Variable | Value |
| --- | --- |
| `CMS_ORIGIN` | Trusted CMS origin |
| `COMMERCE_DB` | Private durable SQLite file |
| `COMMERCE_PAYMENTS_BEARER` | Separate random secret shared only with the settlement connector |
| `COMMERCE_SHIPPING_BEARER` | Optional separate secret for Shipping to look up only order ID and state |
| `COMMERCE_PORT` | Loopback listener port, 4291 by default |

`GET /v1/products` lists published products. A trusted site server exchanges the current CMS user session through the Authorization header to create a reservation with `POST /v1/orders`, list owned orders and cancel a held reservation. Use the same UUID request ID and cart to retry. The stock endpoint `POST /v1/admin/stock` requires the CMS settings permission. Reservations expire in thirty minutes. Order records contain CMS actor IDs and ordered lines.

Payments reads `GET /v1/integrations/orders/{id}`, binds the exact integer total and currency to a provider session, verifies settlement and calls `POST /v1/integrations/payments`. Commerce checks the total again and records idempotent payment receipts. If settlement arrives after inventory has been released, Commerce records `payment_review` for operator reconciliation. Keep the service behind a trusted server. Connectors continue accepting verified receipts after deactivation to reconcile existing orders. Fulfillment, shipping and tax are outside this connector.

Run `npm test` and `npm run package` under a supported Node version.
