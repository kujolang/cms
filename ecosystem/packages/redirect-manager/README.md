# Redirect Manager

Redirect Manager is a standalone Kujo CMS connector and server-side frontend adapter. It supports permanent (301 and 308) and temporary (302 and 307) redirects, atomic CSV imports, conflict and loop checks, and opt-in aggregate 404 monitoring.

## Run on a developer machine

Use Node 24.22.1 or a supported newer Node version listed in the manifest. Run these commands from the plugin directory.

```sh
export REDIRECT_ADMIN_BEARER="$(openssl rand -hex 32)"
export REDIRECT_FRONTEND_BEARER="$(openssl rand -hex 32)"
npm start
```

Keep both variables in the CLI shell when testing locally. Set `REDIRECT_MONITOR_KEY` to a third independently generated value before startup to activate monitoring. The service listens on loopback port 4318 by default and creates its own SQLite database. The platform operator owns the process and secrets. In production, put the service on the trusted network with TLS, connection and request limits, and separate persistent storage for each CMS site. Deploy one service/database per site. There is no cross-site access layer in the connector.

## Install in CMS

1. Run `npm test` and `npm run package`. The ZIP and the detached SHA-256 receipt are in `dist/`. From the CMS backend root, verify the detached receipt with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>` before using the artifact.
2. Upload the ZIP in CMS Studio, or from the CMS backend root run `bash scripts/cms-extensions.sh plugin:install-zip <archive>` with the documented CMS administrator credential. Leave the plugin inactive during configuration.
3. Set plugin `settings.service_url` to the trusted HTTPS service origin. With CMS 1.2.1, obtain the installed plugin record through `GET /v1/plugins`, parse its `config_json`, set `settings.service_url`, and submit the modified full object as `{"config":{...}}` to `PATCH /v1/plugins/:id`. Preserve the existing manifest and package storage receipt in that object. Export `CMS_PLUGIN_REDIRECT_MANAGER_BEARER` to CMS from the same operational secret as `REDIRECT_ADMIN_BEARER`. Keep both connector credentials out of CMS records and public frontend configuration.
4. Follow the CMS egress policy when configuring a private connector. For an isolated loopback fixture only, start CMS with `CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE=true`, `CMS_PLUGIN_HOOK_ALLOW_HTTP=true`, `CMS_PLUGIN_HOOK_URL_ALLOWLIST=127.0.0.1` and a denylist excluding the fixture's address. Keep the service port and path under operator control.
5. Activate through `PATCH /v1/plugins/:id` with `{"status":"active"}`. Check readiness through CMS connector health or the plugin's `GET /health`.
6. Wrap the theme's public request handler as shown below.

## Connect your public site

Import the package from trusted source in the server-only portion of the frontend. The adapter accepts a public web-standard renderer and wraps its existing 404 response. Studio and private API handlers should stay outside the wrapper.

```js
import { withRedirectManager } from "@kujolang/cms-redirect-manager";

export const servePublic = withRedirectManager(renderPublicPage, {
  cmsOrigin: process.env.CMS_PUBLIC_ORIGIN,
  connectorOrigin: process.env.REDIRECT_URL,
  frontendBearer: process.env.REDIRECT_FRONTEND_BEARER,
});
```

The adapter checks activation using the CMS public extension catalog. Only GET and HEAD responses with status 404 are eligible. Existing pages take precedence and publishing a page at a redirect source shadows that rule. Path matching is exact, including case and trailing slash. Sources and destinations are same-origin absolute paths. Query strings are dropped and fragments, redirecting to external origins, and reserved application routes are rejected. A connector or CMS failure leaves the original response intact. One connector lookup and one activation check share an 800 ms deadline.

## Manage rules

```sh
npm run --silent cli -- preview fixtures/legacy-routes.csv
npm run --silent cli -- import fixtures/legacy-routes.csv
npm run --silent cli -- list
npm run --silent cli -- export > redirect-backup.csv
npm run --silent cli -- remove /old-docs
npm run --silent cli -- misses 25
npm run --silent cli -- fingerprint /old-docs
```

CSV files start with `source,target,status`. Imports accept up to 100 rules at a time and preview by default if called directly over HTTP. An import fails as a unit when it encounters a duplicate source, a conflict with an existing rule, or a loop across existing and incoming rules. Use `--replace` when intentionally changing rules and run a preview with the same option. Replaying the same import counts previously applied rules as unchanged. CSV export includes all rules. Restore a large export in batches of at most 100; back up the database to preserve a complete atomic snapshot.

## Service API

| Method and path | Credential | Operation |
| --- | --- | --- |
| GET `/health` | None | Probe SQLite readiness |
| GET `/v1/rules?limit=25&offset=0` | Admin | List rules and total count |
| GET `/v1/rules.csv` | Admin | Export rule CSV |
| POST `/v1/rules/import` | Admin | Send `{csv, dry_run?, replace?}` |
| POST `/v1/rules/remove` | Admin | Send `{source}`; return whether a rule was removed |
| GET `/v1/misses?limit=25&offset=0` | Admin | Read retained 404 fingerprints in descending hit order. The default page starts at offset zero |
| POST `/v1/misses/fingerprint` | Admin | Send `{source}` to look up the fingerprint of a known path |
| POST `/v1/fallback` | Frontend | Send `{source, record?}`; returns `{redirect: {target, status} \| null}` |

The admin API is for the CMS connector and deployment operators. It accepts its dedicated bearer and rejects requests carrying a browser Origin. Avoid exposing it directly as a public browser endpoint. CMS authenticates the human or agent, restricts the four published Abilities to `admin.plugins`, records receipt and audit evidence, and requires request-bound approval before import or removal. CMS registers read operations as `plugin-redirect_manager/redirects-list` and `plugin-redirect_manager/redirects-misses`.

## Verify locally

`npm test` runs the connector and adapter tests with disposable databases and loopback ports. For integration with a repository checkout of Kujo CMS, first run `npm run package`, then `CMS_REPO=/path/to/cms npm run test:cms`. The live check uses disposable development credentials, ports, databases and package storage. It verifies CMS manifest validation, package upload, inactive installation, configuration, connector health, Ability discovery and approved execution, real redirect responses and deactivation. Pass `KUJO_BIN` if the Kujo binary is unavailable on PATH.

## Retention, upgrade and recovery

404 monitoring records keyed path fingerprints and per-UTC-day counts. It excludes raw paths, query strings, IP addresses, client agents and referrers. Keep the monitoring key secret. It permits comparison against guessed paths, so treat reports as protected data. The default retention window is 14 UTC days, configurable from 1–30. Up to 1,000 unique fingerprints are accepted per day. Expired rows are pruned at startup, during monitoring and when retrieving reports. Rotate the key to prevent joining new data with prior fingerprints.

Before upgrading, stop the service and take a consistent SQLite snapshot using SQLite's backup operation. Preserve the previous application ZIP and database snapshot. Start the matching application with the existing database and check health, the rules list, and a public fallback route. The service initializes schema version 1 transactionally and rejects databases from newer versions. Restore the previous ZIP and its database snapshot together if a future upgrade changes the schema.

Deactivate the CMS plugin to stop fallback processing, then stop the connector to suspend its direct operator API. Deactivation and removal of CMS registration leave rules and metrics in the connector's database. Keep or delete that database through approved operator retention procedures. No additional CMS user database is required.

Operators can review a CSV privately with `POST /v1/rules/review`. It reports
the before and after value for each source and a digest that submitters may
supply as `reviewed_digest` when applying. The digest binds the CSV and
current redirect table. List rules with an optional numeric `status`, trace
up to 20 hops with `GET /v1/rules/trace?source=...`, or pass an `expected`
target and status when removing a reviewed rule.
