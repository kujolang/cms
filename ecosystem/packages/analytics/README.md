# Analytics

First-party aggregate page traffic, campaign, referrer and conversion counts.
The browser library requires an explicit consent decision supplied by the site
and honors Global Privacy Control and Do Not Track. It sends named events and
paths without cookies, visitor IDs, URL fragments, raw queries or contact
information. Server storage includes only daily counts for allowlisted
dimensions. Unlisted campaign and referrer values collapse into empty fields.

```sh
npm test
npm run package
npm start
npm run cli -- report http://127.0.0.1:4326
```

Set `ANALYTICS_SITE_ORIGIN`, `ANALYTICS_ADMIN_BEARER` and the comma-separated
`ANALYTICS_PATHS`, `ANALYTICS_EVENTS`, `ANALYTICS_CAMPAIGNS` and
`ANALYTICS_REFERRERS`. Set `ANALYTICS_DB` for independent storage per site and
`ANALYTICS_RETENTION_DAYS` for one to 90 days. Only the configured origin may
submit. Serve the browser module with the theme and route the first-party
`/analytics/events` path to this connector's `/v1/events`. Call the module's
`track` function after the site's consent or conversion workflow has succeeded. Provide the same allowlists to the browser module so it
can discard unlisted paths, campaign values and referrers before transmission.

Install the plugin ZIP, set `settings.service_url` and configure
`CMS_PLUGIN_ANALYTICS_BEARER` in CMS with the corresponding operator secret.
The read-only reporting Ability returns the most recent 200 aggregate rows.
Restrict connector administration to the operator network and apply ingress
rate controls to the collection route. `/health` reports readiness separately.

Deactivate the browser integration at the theme and deactivate the installed
CMS plugin to retire its Ability. The running connector removes expired daily
counts at startup, during collection and reporting, and through an hourly sweep
while idle. If the connector is stopped, the next startup removes expired rows.
Back up or restore the connector database on its own maintenance schedule.
