# Home Services Business

The fictional brand for this blueprint is **Northline Weatherproofing**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Submit a fictional quote inquiry, find it in the CRM, schedule a demo visit and review service-area navigation.

## Route the public site

Start the Tradesman theme and its service runtimes. Copy
[`home-services-site.example.json`](home-services-site.example.json) and set its
origins to your local services. Set Forms Builder and Bookings to the exact
public site origin, then start the bundled gateway.

```sh
node runtime/home-services-site.mjs home-services-site.example.json
```

Use **Book** to select a slot and keep the private cancellation link shown on
the confirmation page. The gateway serves the cancellation form and accepts
its submission on the same origin. Keep query strings out of ingress logs so
booking cancellation tokens stay private.

## Route consented inquiries to CRM

Publish [`quote-form.example.json`](quote-form.example.json) through Forms
Builder's `POST /v1/admin/forms` endpoint. Set
`FORMS_LEAD_PROJECTION_FILE` to
[`quote-lead-projection.example.json`](quote-lead-projection.example.json) and
use a dedicated `FORMS_INTEGRATION_BEARER`. Revise the projection whenever you
publish a new approved form revision. Set Lead Manager's trusted Forms intake
bearer and configure its CRM writer with the dedicated CRM ingestion bearer. Start `runtime/forms-lead-bridge.mjs` with
`BRIDGE_FORMS_ORIGIN`, `BRIDGE_LEAD_ORIGIN`, `BRIDGE_FORM_KEYS`,
`BRIDGE_SIGNATURE_KEY`, `BRIDGE_FORMS_BEARER`, `BRIDGE_LEAD_BEARER`, and
`BRIDGE_PORT=4335` when Reviews uses its default port 4334.
Configure the Forms Builder signed notification URL to the bridge's
`/forms/submitted` path through trusted HTTPS ingress.

The bridge uses the metadata-only notification to request one eligible
consented submission. It sends only the mapped lead fields to Lead Manager.
The Forms submission UUID stays stable across retries. Refresh expired
credentials and retry failed notifications using the Forms operator inbox.

A quote without affirmative contact consent stays in the private Forms inbox.
The bridge records a consented quote once in Lead Manager and CRM, even when
the delivery is retried. Use fictional names and email addresses in the local
fixture. The fixture sends no external email and makes no provider calls.
