# Donations

Donations is an independently installable Kujo CMS connector for sandbox fundraising. Configure campaigns with a purpose, target, currency, suggested amounts and exact minimum/maximum amounts. A donor can select or enter an amount and open a hosted Stripe test checkout through the separate Payments 1.0.0 plugin. Confirmed sandbox payments update public progress. A donor can view and print a private test acknowledgement in the same browser tab. The tab retains up to 20 private contribution references until it closes.

The campaign amounts and progress are test figures. Keep real donor information and payment credentials out of test environments. Campaign progress reports gross verified contributions. Refunds and manual late one-time payment review use the isolated Payments operator workflow. Payments does not send refund adjustments to Donations. A late one-time payment remains out of public campaign progress and cannot issue a confirmed acknowledgement. The acknowledgement carries no tax or charity status.

## Run the connector

Use a supported Node release with `node:sqlite`. Copy `.env.example` to `.env`, set independent randomly generated checkout, settlement and admin bearers, and run `node --env-file=.env src/server.mjs`. Keep the default loopback listener private during local development. The browser's secure-context cryptography requires HTTPS or a loopback origin. Use a private persistent SQLite directory and preserve its file permissions.

Replace the example campaign file with a JSON array matching `fixtures/campaigns.json`. Amounts and targets use integer minor units. Supported two-decimal currencies are USD, EUR, GBP, CAD and AUD. Use a stable campaign key and currency for the life of its contributions. Changing a goal or closing a campaign preserves its existing history. A contribution keeps the purpose and amount captured at checkout.

Run a dedicated Payments 1.0.0 instance for Donations with its own SQLite state, test Stripe API key and webhook secret. Configure the connectors as follows.

| Donations | Payments | Value |
| --- | --- | --- |
| `DONATIONS_ORIGIN` | `PAYMENTS_SITE_URL` | The same public Donations HTTPS origin for checkout return |
| `DONATIONS_PAYMENTS_ORIGIN` | | The private Payments service origin |
| | `PAYMENTS_COMMERCE_ORIGIN` | The private Donations service origin for order lookup and settlement |
| `DONATIONS_CHECKOUT_BEARER` | `PAYMENTS_INTEGRATION_BEARER` | A dedicated shared secret for checkout initiation |
| `DONATIONS_SETTLEMENT_BEARER` | `PAYMENTS_COMMERCE_BEARER` | A different shared secret for trusted payment settlement |

Keep Donations `/v1/integrations/*` and `/v1/admin/*` private at ingress. Payments receives only the opaque contribution reference and trusted amount. Its signed webhook verification and authoritative Checkout Session lookup determine payment state. The hosted return page merely reads current status. Donor names are optional, retained in private SQLite and present only in a valid donor receipt or authorized operator response.

Set an optional fixed `monthly_minor` within a campaign's existing minimum and maximum to offer monthly test donations. Enable `PAYMENTS_RECURRING_DONATIONS=true` on the dedicated Payments instance and add `invoice.paid` to its Stripe test-mode endpoint. A recurring contribution sends `interval: "month"` with the configured amount. Checkout remains in Stripe test mode. A recurring agreement itself adds nothing to campaign progress.

Each verified, full invoice adds one contribution to gross progress. The private acknowledgement shows up to 24 recent invoices. The durable ledger retains their identities beyond that display limit. Out-of-order invoices preserve their original billing periods. Use the Stripe test dashboard to cancel a schedule and stop future billing. Closing a campaign stops new agreements. Existing agreements continue according to the provider schedule. Preserve both private SQLite databases when moving or upgrading these services. This Donations version adds invoice tables to the existing database and sets its schema version to 2. Take a consistent backup before upgrading. Older runtimes reject that schema version.

## Install and operate

Run `npm run package` to generate the ZIP and detached SHA-256 manifest under `dist/`. Upload the ZIP through CMS Extensions, configure the connector `service_url` and set `CMS_PLUGIN_DONATIONS_BEARER` to `DONATIONS_ADMIN_BEARER` on the CMS runtime. Activate the plugin explicitly. Its permission-gated `plugin-donations/donations-summary` Ability returns campaign, confirmed and review counts. The standalone connector serves the donor workflow at `/campaigns`. The operator can inspect contribution status in `GET /v1/admin/contributions?offset=0` with the admin bearer and review payment delivery in Payments.

Run `npm test` for local contract tests. Set `PAYMENTS_SOURCE` to the tested Payments `src/server.mjs` with its locked dependencies installed for `npm run test:payments`. That integration runs the real connectors with a local Stripe protocol fixture. After packaging, set `CMS_REPO` for `npm run test:cms` to verify manifest, digest-pinned upload, activation, health, secured Ability and deactivation. Set `CHROME_BIN` for `npm run test:browser` to verify the donor flow with an isolated Chromium profile and intercepted hosted checkout. The fixtures never contact Stripe. A provider-hosted test run requires separately configured Stripe test credentials.

The existing private `/v1/admin/contributions` history accepts `campaign=CAMPAIGN_KEY`, including historical campaigns that are no longer configured. Follow `next_offset` for the next page. Donor receipts and the public campaign progress contract are unchanged.

Private contribution history also filters by `currency`, `interval=once|month`, `state=held|expired|paid|payment_review`, and creation window `from` through `until` (epoch milliseconds, exclusive upper bound). Use `view=ledger` to reconcile contribution IDs, amounts and states without donor names, purpose text or invoice identifiers.
