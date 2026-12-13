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
npm run cli -- breakdown http://127.0.0.1:4326 --group path --event page_view --limit 20
```

Set `ANALYTICS_SITE_ORIGIN`, `ANALYTICS_ADMIN_BEARER` and the comma-separated
`ANALYTICS_PATHS`, `ANALYTICS_EVENTS`, `ANALYTICS_CAMPAIGNS` and
`ANALYTICS_REFERRERS`. Set `ANALYTICS_DB` for independent storage per site and
`ANALYTICS_RETENTION_DAYS` for one to 90 days. Only the configured origin may
submit. Serve the browser module with the theme and route the first-party
`/analytics/events` path to this connector's `/v1/events`. Call the module's
`track` function after the site's consent or conversion workflow has succeeded. Provide the same allowlists to the browser module so it
can discard unlisted paths, campaign values and referrers before transmission.

Install the plugin ZIP, set **Service URL** in Studio's plugin settings, and
activate Analytics. Set a separate `ANALYTICS_REPORT_BEARER` in the connector
and use that value for `CMS_PLUGIN_ANALYTICS_BEARER` in the CMS environment.
The CLI accepts the same reporting bearer and also supports the existing
operator bearer. Keep both values in protected configuration. Restrict reporting
to the operator network and apply ingress rate controls to the collection route.
`/health` reports readiness separately.

For sites that verify consent through an asynchronous first-party lookup, pass `consent: () => canTrackCurrentVisit()`. Analytics invokes it for each eligible event and sends the event only on an explicit `true` decision. The callback should check the current policy and deny absent, expired, or withdrawn consent. Lookup errors and browser privacy signals suppress events. The existing boolean option remains supported.

## Reports

Open `/admin` on the Analytics connector and enter the reporting bearer to
view aggregates. Filter by UTC dates, event, page path, campaign, or referrer.
Group reports by day or by a retained dimension. Results support pagination
and a CSV download of the current page. **Lock reports** clears the active
bearer and displayed results. The dashboard calls the same read-only breakdown
endpoint as the CLI and registered Analytics Ability.

- The existing `GET /v1/report` and `analytics-report` Ability return the most
  recent 200 aggregate dimension rows and indicate truncation.
- `GET /v1/report/breakdown` accepts inclusive UTC dates `from` and `to`,
  `group=day|event|path|campaign|referrer`, exact allowlisted `event`, `campaign`
  and `path` filters, `limit` (1–100), and `offset`. Use the returned
  `next_offset` for the next page. `total` counts events across all matching
  rows. An empty campaign or referrer value means unattributed. Days with
  no records are omitted. Compare `available_from` with the requested dates
  before interpreting a zero outside the configured retention window.
- The `analytics-breakdown` CMS Ability uses the same report with event and
  campaign selectors. Select a group of `path` to list page counts. Use the
  direct connector API or CLI to filter to an exact page path.

With a CMS credential granted `cms.read` and `admin.plugins`, use the gateway
API (`POST /v1/abilities/plugin-analytics/analytics-breakdown/run`, body
`{"input":{"group":"campaign","event":"page_view"}}`), the CMS CLI, or
the authenticated MCP bridge:

```sh
bash scripts/cms-ai.sh run plugin-analytics/analytics-breakdown '{"group":"path"}'
```

Discover `plugin-analytics__analytics-breakdown` through the
[Kujo Ability host](../../../docs/abilities.md#agent-hosts). Event counts do
not represent unique people or sessions. Configure conversion value and event
names in the site workflow before interpreting the resulting counts.

Deactivate the browser integration at the theme and deactivate the installed
CMS plugin to retire its Ability. The running connector removes expired daily
counts at startup, during collection and reporting, and through an hourly sweep
while idle. If the connector is stopped, the next startup removes expired rows.
Back up or restore the connector database on its own maintenance schedule.

The browser client accepts an optional reviewed `events` allowlist. It
declines malformed addresses and leaves attribution empty when a URL repeats
its campaign parameter. Private reports accept an allowlisted `referrer`
filter and day grouping can include zero-count dates within retention with
`fill_days=true`. The CLI accepts `--referrer DOMAIN` and `--fill-days true`.

Protected breakdown reports can filter by a retired path, event, campaign or referrer when the value still occurs in the selected retained dates. The current collection configuration continues to govern new events.
