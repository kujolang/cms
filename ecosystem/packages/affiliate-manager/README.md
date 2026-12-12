# Affiliate Manager

Create first-party referral links and report attributed commissions.
Configure a versioned program file with a fixed destination path,
currency, commission basis points and attribution time window. Use
`examples/programs.json` as a starting point.

Register the pinned plugin, activate it and run `npm start` with
`CMS_ORIGIN`, `AFFILIATES_SITE_ORIGIN`, `COMMERCE_ORIGIN`,
`AFFILIATES_PROGRAMS`, `AFFILIATES_SIGNING_KEY`,
`AFFILIATES_INTEGRATION_BEARER` and `COMMERCE_AFFILIATES_BEARER`.
Configure the same distinct Commerce lookup bearer on Commerce.
Use a private SQLite file via `AFFILIATES_DB`.

A public link `GET /r/PROGRAM_CODE` redirects only to its configured
first-party path and passes an expiring signed referral. It sets no
cookie. The site's trusted checkout adapter manages customer consent
and should retain a token only when the customer approves attribution.
After confirmed payment, that adapter calls `POST /v1/conversions` with
`order_id`, `referral_token` and explicit `consent: true` using the
affiliate integration bearer. Commerce confirms the paid order and the
eligible items amount after discounts, excluding tax and shipping.
Replays preserve the recorded conversion.

An authorized CMS reviewer with `affiliates.report` can export grouped
commission evidence from `GET /v1/report` using optional ISO dates or timestamps with a time zone
`from` and `until`. Reports group affiliate and currency pairs by the
recorded conversion date, up to 200 pairs per page. If `truncated` is
true, pass `next_offset` as `offset` with the same `from` and `until`.
Before using a report for payout review, submit `{"order_id":"ORDER_UUID"}`
to `POST /v1/report/reconcile` with the reporting session. The connector
records only Commerce's verified refund balance. The report shows the gross
commission, checked commission without a recorded refund, commission on
fully refunded orders, partial refunds awaiting manual review, and unchecked
conversions. Review the oldest check time and recheck orders after refunds.
The connector creates no disbursements or payout instructions. Run
`npm test` and `npm run package` to verify the archive.

Use `affiliate=PARTNER_KEY` on the authorized payout report to narrow reconciliation to one affiliate, retaining the amount and settlement breakdown for each currency.

Payout review can filter by `currency`, settlement category (`settlement=clear|full_refund|partial_refund|unchecked`) or a stale-check threshold (`checked_before` in epoch milliseconds). Use `limit` from 1 to 200 for partner/currency rows and `summary=true` for totals grouped by currency across the whole selection. When a report is truncated and has no continuation offset, narrow the date or affiliate filters.
