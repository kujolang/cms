# Digital Downloads

Serve a private file to the authenticated buyer of its SKU. Digital Downloads
checks the live CMS activation state and asks Commerce for the signed-in user's
order over a trusted server-to-server connection. Only a paid order with the
configured product and SKU authorizes the file. The trusted Commerce order
must include exact `total_minor` and `refunded_minor` fields. A partial refund
preserves eligibility. A verified full refund, held, cancelled or review
order, or missing refund evidence makes the file unavailable.

Register the digest-pinned ZIP, configure its service URL and activate it in
CMS. Place the files outside public directories in an operator-owned directory
with mode `0700`. Each file must be a regular file owned by the service user
with mode `0600`, a configured SHA-256 digest and a size of 1 byte through 8 MiB.
Use `examples/files.json` and the fictional demo booklet as configuration
examples.

Run `npm start` with `CMS_ORIGIN`, `COMMERCE_ORIGIN`, `DOWNLOADS_ROOT` and
`DOWNLOADS_MAP`. The listener uses loopback on port 4295 by default. A trusted
site server calls `GET /downloads/ORDER_UUID/FILE_KEY` using the customer's
current CMS session as the Authorization bearer, then streams the attachment
to that customer. Preserve the attachment disposition and private no-store
headers. Keep the CMS session in the site server. This connector has no
anonymous file handler.

## Optional expiring claims and delivery history

Set `DOWNLOADS_POLICY` to a private operator-managed JSON file. Use
[`examples/policy.json`](examples/policy.json) as the configuration model.
Set `database_path` to a persistent SQLite file protected by the service
user, `ttl_seconds` to 15–900 seconds, and `max_downloads` to 1–100 deliveries
per order and file. Back up this database to preserve delivery counts. Run
replicas against the same local SQLite state when enforcing a shared limit.

Enabling the policy disables the direct route. From the trusted site server,
use the buyer's current CMS session as the Authorization bearer:

| Request | Purpose |
| --- | --- |
| `POST /v1/claims` with `{"order_id":"ORDER_UUID","file_key":"FILE_KEY"}` | Check current ownership and entitlement, then return a short-lived path and remaining deliveries. |
| `GET /downloads/claims/CLAIM_UUID` | Redeem a single delivery using the same active CMS buyer account. |
| `DELETE /v1/claims/CLAIM_UUID` | Cancel an unused link as the same buyer. A canceled link consumes no delivery allowance. |
| `GET /v1/history?offset=0` | Return 25 recorded deliveries at a time, only for the current buyer. |

The returned path holds a reference with no session or bearer credential. It
works only when the trusted server forwards a current session for the original
buyer. The service checks ownership and payment again when serving the file,
so a full refund invalidates already-issued claims. Reissuing an unused link
does not extend its original expiry. A verified file and an atomic allowance
check are required before sending bytes. Each admitted delivery uses one
allowance, even if the recipient disconnects while receiving the file.

With policy unset, the trusted direct route continues to work. Run
`npm test` and `npm run package` under a supported Node version.

Download history can be filtered by exact `order_id`, `file_key`,
inclusive UTC `from` and exclusive `before`. Continue with the returned
`next_offset` until it is null. Filters only select from the current
buyer's own delivered records.

The connector rechecks plugin activation and the current paid order after
file verification, before it sends bytes or consumes a claim. An order
refunded during verification leaves its download allowance unchanged.
