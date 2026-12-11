# Taxes

Run quotes against versioned operator-provided rates keyed by country,
optional region, currency and tax category. The calculation rounds each
line to the nearest minor unit using half-up rounding. Both tax-inclusive
and tax-exclusive prices are supported. Missing regions fall back to a
country rule only when that rule is present. Missing destinations or
categories produce errors. The example rates are fictional test data.

Register the pinned ZIP, activate the plugin, and run `npm start` with
`CMS_ORIGIN`, `TAX_RATES`, a private `TAX_DB` and a dedicated
`TAX_BEARER`. The service listens on loopback port 4333 by default.

A trusted order service assigns line tax categories from its own installed
catalog and calls `POST /v1/quote` with currency, destination and integer
line amounts. The response includes a rate revision, line breakdown and
fingerprint. After accepting the price, send the same quote request and
fingerprint to `POST /v1/records/TRANSACTION_UUID` for a durable receipt.
The connector keeps the accepted breakdown, coarse jurisdiction and
transaction UUID. It does not require an address or customer identity.
Existing receipts can be read with the trusted service bearer after
deactivation. Use the private records as calculation evidence.

## Stripe Tax sandbox

Set `TAX_PROVIDER=stripe_sandbox`, `TAX_STRIPE_TEST_API_KEY` and
`TAX_STRIPE_CONFIG` to select the optional provider. Use a test-only key
with calculation permissions. Start from `examples/stripe-tax.json` and
review each configured destination and tax code. The manual rate table
remains the default through `TAX_PROVIDER=manual`.

The adapter sends a calculation to the fixed Stripe API endpoint with the
pinned API version `2026-11-18.endive`. This sandbox release permits
explicitly configured Canadian provinces or territories in CAD or USD.
Stripe Tax accepts a Canadian province and country without a street
address. The connector sends a province, currency, amount, mapped tax
code and opaque line reference. Stripe account setup and registrations
are managed separately. [Stripe Tax calculation API](https://docs.stripe.com/api/tax/calculations/create), [Stripe customer location requirements](https://docs.stripe.com/tax/customer-locations).

Both the quote and commit routes verify sandbox mode, currency,
destination, every priced line, shipping and exact net, tax and gross
totals. For Commerce shipping, reserve line ID `shipping` and map its
tax category to `txcd_92010001`. The sandbox requires a positive
non-shipping item. Zero-value lines add zero tax. On first commit the
adapter recalculates and compares the approved financial fingerprint.
Stripe may return a new calculation ID for the same totals. The receipt
retains the ID from the accepted recalculation and replays it without
calling Stripe again. Provider errors and unsupported destinations fail
the quote instead of authorizing a payable total. [Stripe Tax calculation object](https://docs.stripe.com/api/tax/calculations/object).

The adapter calculates sandbox prices only. It creates no Stripe Tax
transactions, filing records, or payment intents. Tests use a local
protocol fixture and perform no provider calls. Test and package with
`npm test` and `npm run package`.

Trusted callers can use `GET /v1/records?offset=0` to reconcile up to 50 recent receipts by transaction, timestamp, currency, totals and fingerprint. Follow `next_offset` to continue. Line details and provider identifiers stay on individual receipts. History remains readable with the tax bearer after deactivation.

Tax history also supports checkout `currency`, calculator `provider` (`configured_rates` or `stripe_tax_sandbox`), and `from` (inclusive) / `until` (exclusive) epoch-millisecond receipt times. Adjust `limit` from 1 to 50. Use `summary=true` for record counts and tax totals grouped by currency across the filtered range. A summary can include up to 300 currencies. Narrow the filters when the range contains more.

A paged operator response includes `truncated: true` when matches remain beyond the supported offset and `next_offset` is null. Narrow the filters to continue.
