# Nonprofit Organization

The fictional brand for this blueprint is **Fresh Route Cooperative**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Copy `nonprofit-site.example.json` and configure the service origins. Set
the same public site origin in Cause, Donations, Payments and Newsletter.
Set `DONATIONS_CAMPAIGNS_FILE` to the bundled
`donations-campaigns.example.json`. Run the dedicated sandbox Payments
receiver described in the Donations README with
`PAYMENTS_RECURRING_DONATIONS=true`. Its test-mode webhook accepts signed
`invoice.paid` events alongside one-time checkout events. Run the bundled
site adapter with Node 24 or later.

```sh
node runtime/nonprofit-site.mjs nonprofit-site.example.json
```

Follow Cause's Donate link to the same-origin campaign. Choose a one-time
or fixed monthly sandbox contribution and return to `/checkout/return`.
The private receipt stored in that browser tab shows verified contributions.
Monthly agreements show the invoices already paid for each billing period.
The return URL carries no donor credentials or payment decision. Public
campaign progress reflects confirmed test contributions. The receipt is a
test acknowledgement and carries no tax status.

The site also routes volunteer events, double-opt-in newsletter signup
and the published Privacy Manager policy. Configure consent management
and authenticated privacy requests through your existing account service.
Use the Stripe test dashboard to stop future billing on a test agreement.
