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

This connector uses configured rates. Automated tax provider integrations,
jurisdiction rules and legal filing are outside this version. Test and
package with `npm test` and `npm run package`.
