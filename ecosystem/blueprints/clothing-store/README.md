# Clothing Store

The fictional brand for this blueprint is **Still Loom**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Check sample product variants, shipping, a sandbox checkout, a coupon, tax calculations and anonymous analytics.

The packaged gateway joins Thread's browser bag to Commerce and Payments.
Run the Shop with the documented Commerce, Shipping, Taxes and Discounts
settings and point Payments to the matching Commerce instance. In the site
server, call `createCheckoutGateway` from `runtime/checkout-gateway.mjs`.
Provide the frontend origin and loopback service origins, the Payments
integration bearer and an `authenticate(request)` function that resolves the
site's existing signed-in account to its current CMS identity session on the
server. Include the Payments `/checkout/return` page in the route map. Cookie
and CMS session handling remain with the site's account service.

Start with the published Dockside Overshirt variant and set its stock as an
operator. The acceptance fixture uses USD, Michigan, ground shipping, a
15 percent coupon, and a local mock Stripe protocol. It checks an explicit
quote, a guarded reserve, exact payment amount, signed provider verification,
receipt replay and private tax evidence.
