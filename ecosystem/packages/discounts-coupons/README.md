# Discounts & Coupons

Configure fixed or percentage discounts and redeem them through a trusted Commerce server. Amounts are exact integers in the order currency's minor units. Subtotal is the total of the supplied lines before tax, shipping or other external calculations.

## Install

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached receipt with the CMS repository's `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload in Studio or run `scripts/cms-extensions.sh plugin:install-zip`.

Configure `DISCOUNTS_CMS_ORIGIN`, a dedicated `DISCOUNTS_STATUS_BEARER`, and a separate `DISCOUNTS_INTEGRATION_BEARER`, each at least 32 characters. Run `npm start`; the local port is 4334. Set the installed plugin's `settings.service_url` and configure `CMS_PLUGIN_DISCOUNTS_COUPONS_BEARER` with the status credential. Activate the plugin after checking readiness. Use HTTPS and restricted network ingress in production. The CMS Ability `plugin-discounts_coupons/discounts-status` requires `admin.settings` and returns aggregate counts only.

## Define coupons

A CMS operator with `discounts.manage` creates or updates a coupon through `POST /v1/admin/coupons` using their user session. Use `expected_version:0` for create and the current version for subsequent edits. List definitions with `GET /v1/admin/coupons`. Use [the sample](examples/coupon.json) as a starting point.

- Fixed discounts use `mode:"fixed"`, a positive `fixed_minor`, and exactly one currency.
- Percentage discounts use `mode:"percentage"`, `basis_points` from 1 to 10,000, and one or more currencies.
- `eligible_skus` optionally limits the discounted item subtotal. `minimum_by_currency` checks the subtotal across all items.
- `starts_at` is inclusive and `ends_at` is exclusive. Use ISO-8601 timestamps with an explicit time zone or null for an open end.
- `usage_limit` caps committed redemptions for the coupon code across policy revisions. A null limit is unlimited.

## Compose with Commerce

Call `POST /v1/preview` through the trusted integration credential with `{code,currency,lines:[{sku,quantity,unit_minor}],order_id}`. The order ID may be omitted for preview. Resolve SKUs and prices from the server's authoritative order snapshot. Do not forward buyer-submitted prices or send the integration bearer to a browser.

The response includes `subtotal_minor`, `eligible_minor`, `discount_minor`, `total_minor`, `remaining_uses` and `coupon_version`. The percentage is calculated once on the eligible total, rounding down to a minor unit. Every discount is capped at the eligible subtotal. Preview consumes no quota.

At the order's final coupon commitment, call `POST /v1/redeem` with the same data and a stable `order_id`. Include `expected_coupon_version` from preview if you need to reject a changing quote. Store the returned receipt and apply only its exact `discount_minor` to the corresponding authoritative order. A later duplicate request for the same order and normalized input returns the original receipt with `reused:true`. Different amounts, currency or coupon code for that order conflict. SQLite serializes usage checks and writes the receipt in the same transaction. No redemption automatically expires or releases quota after an order is cancelled. Reconcile such cases operationally.

The connector does not create orders or take payments. The remote redemption and a Commerce order write are independent transactions. Use stable order IDs and retain the redemption receipt through retries and recovery.

Use `GET /v1/admin/redemptions/:order_id` with a `discounts.manage`
session to recover the exact committed calculation, even after the coupon
expires. The lookup leaves quota unchanged.

## Verify and maintain

```sh
npm run --silent cli -- POST /v1/admin/coupons examples/coupon.json
npm run --silent cli -- POST /v1/preview examples/order.json
npm run --silent cli -- POST /v1/redeem examples/order.json
```

The CLI uses `CMS_SESSION_TOKEN` for manager actions and the dedicated integration credential for quotes and redemptions. The protected SQLite store belongs to one site. Keep the database and detached release receipt with your upgrade and backup records. Deactivation stops new previews and redemptions while preserving stored coupon definitions and receipts. A Studio coupon workspace is outside this release.

Build the archive and then run `CMS_REPO=/path/to/cms npm run test:cms` for digest-pinned installation and real CMS authorization checks with fictional orders.

Use the same manager session with `GET /v1/admin/redemptions` to
review compact order-level receipt evidence. Filter by `code`,
`currency`, inclusive `minimum` discount in minor units, inclusive
UTC `from`, and exclusive `before`. Continue through `next_offset`.
