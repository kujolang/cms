# Search

Search adds full-text ranking over Kujo CMS's bounded public text projection. It indexes titles, descriptions, summaries, and taxonomy labels. The connector refreshes from the anonymous WebMCP site index and confirms each returned record against CMS's current anonymous exact-record endpoint. Drafts, hidden records, and search-excluded records cannot appear in results. A changed or unpublished record in an older snapshot is suppressed until the next successful refresh.

## Start locally

Run the connector with Node 24.22.1 or newer as declared in the manifest. This package has no npm dependencies. The runtime uses Node's SQLite library with FTS5.

```sh
export SEARCH_ADMIN_BEARER="$(openssl rand -hex 32)"
export SEARCH_CMS_ORIGIN=http://127.0.0.1:4200
export SEARCH_SITE_ORIGIN=http://127.0.0.1:4200
npm start
```

`SEARCH_CMS_ORIGIN` is the anonymous CMS API origin. `SEARCH_SITE_ORIGIN` must match the public origin in the CMS instance's `CMS_SITE_URL`. Keep WebMCP enabled and keep its index page-size ceiling at 100 or above. The connector listens on loopback port 4319 by default.

## Install and activate

1. Run `npm test` and `npm run package`. The versioned ZIP and detached digest receipt are written in `dist/`. From the CMS backend root run `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`.
2. Install the ZIP in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>` from the backend repository using documented CMS administrator authentication. Install inactive.
3. Set plugin `settings.service_url` to the trusted connector origin using the CMS plugin endpoint. Get the plugin through `GET /v1/plugins`, parse `config_json`, merge `settings.service_url` into the full object, and PATCH it as `{"config":{...}}` to `/v1/plugins/:id`. Preserve the installed manifest and package receipt. Store the dedicated Linux or process secret `CMS_PLUGIN_SEARCH_BEARER` in the CMS runtime using the same value as `SEARCH_ADMIN_BEARER` in the connector. Keep them out of Studio and public frontend configuration.
4. Update `/v1/plugins/:id` with `{"status":"active"}`. Health is ready after the first successful refresh. Access the catalog through the same CMS backend configured in the connector.

Reach production connector endpoints over TLS on a restricted network. For a disposable loopback CMS fixture, use `CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE=true`, `CMS_PLUGIN_HOOK_ALLOW_HTTP=true`, an explicit loopback-only allowlist and a denylist excluding only the fixture address. The connector never needs the CMS bootstrap token.

## Query and report

```sh
npm run --silent cli -- query "coastal walking"
npm run --silent cli -- status
npm run --silent cli -- refresh
npm run --silent cli -- metrics
```

The public route is `GET /v1/search?q=coastal+walking`. Queries support 1–12 words and up to 200 characters. Every word must match indexed text. Search compares case and accents through the SQLite Unicode tokenizer. Query options include `type=article`, `lang=en`, `taxonomy=category&term=Travel`, and `limit=10` (1–20). The response includes `results` and a `truncated` indication when an index or candidate cap limits coverage, when a refresh has failed, or when live CMS checks discard stale candidates.

To connect a theme, call the package's ordinary server-side client. Render response strings as text and link to the validated result URL.

```js
import { createSearchClient } from "@kujolang/cms-search";

const search = createSearchClient(process.env.SEARCH_URL);
const { results } = await search("coastal walking", { type: "article", limit: 10 });
```

Theme operators can also proxy the search route on their own origin. Apply public ingress rate limits and omit query-string logging for this route. The default connector limit is 12 requests per minute with three in flight. Each query revalidates up to 25 candidate records and observes a five-second CMS deadline. Size your limit against the CMS rate budget, cache only static frontend assets, and keep result responses uncached so administrative publication changes take effect.

| Method and path | Credential | Operation |
| --- | --- | --- |
| GET `/health` | None | Report readiness |
| GET `/v1/search` | None | Query ranked, current public results |
| GET `/v1/index` | Operator | Inspect index readiness, size and freshness |
| GET `/v1/metrics` | Operator | Read up to 30 UTC days of total and empty-result counts |
| POST `/v1/index/preview` | Operator | Check relevance for a synthetic query |
| POST `/v1/index/refresh` | Operator | Atomically refresh the public index |
| POST `/v1/index/refresh/queue` | Operator | Accept a queued refresh and return HTTP 202 |

CMS exposes index status, metrics and queued refresh under the `plugin-search` Ability namespace. The standard CMS permission `admin.plugins` protects the three operations and refresh requires request-bound approval. The Ability confirms acceptance and coalesces repeated requests while a queued refresh is pending. The worker checks that Search is still active before fetching the index. Check `search.status` or `GET /v1/index` afterward for `refresh_pending`, `last_refresh` and `degraded`. Direct operator and CLI refresh commands wait for the rebuild to finish. Public text queries can use the public connector route without credentials. The connector's operator routes reject browser-origin requests.

## Preview relevance

Use made-up examples to test how the current ranking and filters affect the first result. The private API accepts one JSON body marked `"synthetic": true`. Its ranking, filters and live publication checks match the public route. Set `expected_top_id` to a `type:slug` identifier or to `null` when you expect no matches. Omit it to inspect the ranking without an assertion.

```sh
npm run --silent cli -- preview < synthetic-preview.json
```

```json
{"synthetic":true,"q":"coastal walking","type":"article","limit":3,"expected_top_id":"article:coastal-paths"}
```

The response contains ranked `results`, `truncated`, and `top_hit` (an ID or `null`). When an expectation is supplied, it also includes `expectation_met`. The CLI prints the result and exits with status 1 when the expectation fails. If `truncated` is true, the evaluation has incomplete coverage. Refresh the index after underlying CMS changes before certifying a complete result. Preview accepts up to 2 KiB and 10 results, with six requests per minute and one in flight. The connector stores no preview terms or results and does not add previews to visitor metrics. Use synthetic input only and keep request-body logging disabled at your ingress.

## Settings and operations

`SEARCH_WEIGHTS` is four comma-separated numbers in title, description, summary and taxonomy order. Defaults are `5,2,1,2`. Values must be 0.1–20. Change them in the service environment and restart. Source text is limited to the WebMCP projection, including truncated summaries. It does not ingest whole documents or protected CMS content.

In a synthetic relevance preview, set `expected_top_id` to a record identifier
and `within` to a rank limit, such as `3`. The result reports
`expected_rank` when the record appears and fails the CLI expectation if
the verified public record ranks below that limit.

The index refreshes every 300 seconds by default. Set `SEARCH_REFRESH_SECONDS` within 60–3,600 and `SEARCH_MAX_DOCUMENTS` within 1–2,000. A failed refresh leaves the existing snapshot intact and sets `degraded` in operator status. The public route requires a live CMS response and never serves an unchecked cached hit. Changing CMS activation to inactive turns off the public query route.

The index exists in memory only and rebuilds on restart. The connector persists only UTC day, completed-query count and empty-result count in the SQLite database specified by `SEARCH_METRICS_PATH`. Expired rows are pruned at startup and during queries and reporting. There are no raw queries, IP addresses, access tokens or result histories in that database. This is a separate database per site. Keep it with the deployment's protected storage, take a SQLite backup before updating, and restore the previous ZIP and backup together if rolling back. Deactivation leaves the aggregate database intact.

## Verify

Run `npm test` for search ranking, filtering, publication revalidation, refresh, and boundary checks. Run `npm run package` and then `CMS_REPO=/path/to/cms npm run test:cms` for live installation, draft exclusion and deactivation on a disposable CMS instance. Set `KUJO_BIN` when the runtime is outside PATH.

A synthetic preview can require or block reviewed IDs using
`required_ids` and `blocked_ids`, assert `min_results` or `max_results`,
and reject truncated results with `require_complete`. Each assertion
has a separate result under `checks`. The CLI exits nonzero if an
assertion fails.
