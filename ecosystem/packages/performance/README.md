# Performance

Measure a small set of public frontend routes from the connector's host.
Each report records HTTP status, sample p95 header and total response time,
decoded size, cache controls, validators and asset recommendations. The
measurements describe this connector-to-site path. They do not replace
real-user browser telemetry or compressed transfer accounting.

Register the pinned ZIP and activate it. Run `npm start` with
`CMS_ORIGIN`, `PERFORMANCE_SITE_ORIGIN`, a fixed
`PERFORMANCE_BUDGETS` file and optional `PERFORMANCE_PORT` (4339).
Use the example profile for approved public paths and thresholds.

The trusted site server calls with a CMS operator session. Give it
`performance.read` for `GET /v1/report` and `performance.manage`
to start `POST /v1/probes` or clear the locally cached report via
`POST /v1/report/invalidate`. Export reports before restarting the
connector if durable performance evidence is needed.
A probe never forwards CMS authentication headers to the measured site.

With `PERFORMANCE_CACHE_ORIGIN` and a dedicated `PERFORMANCE_CACHE_TOKEN`,
a trusted operator with `performance.manage` can call
`POST /v1/cache/purge` with an empty body. The connector sends only the
configured public paths as `{"paths":[...]}` to the configured adapter at
its fixed `/v1/cache/purge` route. A site adapter must authenticate the
dedicated bearer token, invalidate each path idempotently in the site's
cache, and return HTTP 204 after completion. The connector clears its
report after receiving that confirmation. Deployment owners supply the
adapter for their cache or CDN.

Run `npm test` and `npm run package` for the archive.

## Compare consecutive probes

`GET /v1/report/comparison` uses the existing reporting permission and compares the two latest completed measurement runs with the same active profile. Per-route deltas retain their units in milliseconds or decoded bytes. A route without comparable measurements has a null delta. Report invalidation, successful cache purge, and restart clear the in-memory comparison.

## Distinguish uncertainty from a budget miss

Reports include successful sample counts, HTTP status counts, median timing values, and route totals. Interrupted routes retain completed sample history without claiming a complete measurement. Comparisons use a digest of the site, sample count, and exact route budgets. A failed runner preserves the preceding report and sets `last_probe_failure` until a successful probe or invalidation.
