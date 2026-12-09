# Home Services Business

The fictional brand for this blueprint is **Northline Weatherproofing**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Submit a fictional quote inquiry, find it in the CRM, schedule a demo visit and review service-area navigation.

## Route consented inquiries to CRM

Configure Forms Builder's revision-specific lead projection and Lead Manager's
trusted Forms intake bearer. Start `runtime/forms-lead-bridge.mjs` with
`BRIDGE_FORMS_ORIGIN`, `BRIDGE_LEAD_ORIGIN`, `BRIDGE_FORM_KEYS`,
`BRIDGE_SIGNATURE_KEY`, `BRIDGE_FORMS_BEARER` and `BRIDGE_LEAD_BEARER`.
Configure the Forms Builder signed notification URL to the bridge's
`/forms/submitted` path through trusted HTTPS ingress.

The bridge uses the metadata-only notification to request one eligible
consented submission. It sends only the mapped lead fields to Lead Manager.
The Forms submission UUID stays stable across retries. Refresh expired
credentials and retry failed notifications using the Forms operator inbox.
