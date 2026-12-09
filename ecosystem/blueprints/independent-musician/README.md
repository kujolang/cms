# Independent Musician

The fictional brand for this blueprint is **Mothline Ensemble**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Run `createCheckoutGateway` from `runtime/checkout-gateway.mjs` with
`pricingMode: "simple"`, the Commerce, Payments and Digital Downloads
origins, and the private Payments integration bearer. The host account
service supplies `authenticate(request)` to resolve its current site
session to a CMS user session on the server. Set `downloadLinks` from
`download-links.example.json`. Each entry identifies a Commerce product
and SKU and the matching file key in Digital Downloads. File paths and
storage credentials stay in Digital Downloads.

Configure both hosted checkout return URLs to this site's
`/checkout/return`. Buyers open an order from their signed-in Commerce
history and use its download link after verified payment. The return
page stays neutral on cancellations or unlabeled returns. It reads
status from Commerce and does not treat provider query parameters as
payment confirmation. Buyers can also revisit `/checkout/orders`
directly. The receipt hides downloads after a full refund. Digital
Downloads checks access again on each request.

Preview the concert listing, exercise newsletter signup, and try the
sandbox booklet purchase, receipt, download and refund flow.
