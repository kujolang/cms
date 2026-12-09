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

Run `npm test` and `npm run package` under a supported Node version.
