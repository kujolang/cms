# Campaign Manager

Plan private marketing campaigns in CMS, generate first-party UTM links and
summarize consent-aware conversion events from the Analytics connector.

```sh
npm test
npm run cli -- link examples/spring.json https://community.example
npm run cli -- report examples/spring.json analytics-export.json
npm run package
```

Create a CMS content type with key `campaign`, and create and publish the
referenced landing article or page. With an authorized `CMS_API_TOKEN`, run
`npm run cli -- save examples/spring.json http://127.0.0.1:4200`. The save
command verifies the public landing entry and creates a private draft.
It reuses an identical draft and reports a conflict on customer edits.

Add the campaign key and conversion event to the first-party Analytics
allowlists. Attribution comes from the current consented landing URL or a
site-owned consent-aware adapter. The module never stores a visitor
identifier. A conversion may be recorded on another configured route with
the same campaign key. Exports are aggregate only.

## Read the current campaign report

Use a dedicated read-only `ANALYTICS_REPORT_BEARER` configured on both the
trusted server running the CLI and the Analytics connector. Set
`CAMPAIGN_ANALYTICS_ORIGIN` to that deployment's Analytics HTTPS origin
or to HTTP loopback for a local fixture. Keep this reporting credential
on the server. The Analytics origin comes from operator configuration.

```sh
npm run --silent cli -- report-live examples/spring.json --from 2026-02-01 --to 2026-02-03
```

Use a reviewed campaign definition whose key, landing path, `page_view`
and conversion event are in that Analytics deployment's collection
allowlists. The CLI requests daily aggregates for views of the exact
landing and for conversions across configured paths with the same
campaign key. Dates are inclusive UTC days. Omit them to use Analytics'
configured reporting window, up to 90 days.

The joined result includes totals, reported days and the retention
boundary in `available_from`. A `truncated` result means the requested
window extends before the configured retention boundary. Days before
that boundary carry no measured counts. A missing selector, invalid
aggregate, or incomplete scoped response fails the report. Active
collection can change between the two aggregate reads. The result
contains only sparse daily totals for retained consented events.
Use the existing `report` command for a saved aggregate export.
Add `--format csv` to export the scoped total and daily rows to a
spreadsheet. Every row carries the requested dates and retention coverage.

To run the local companion fixture, set `CAMPAIGN_ANALYTICS_PACKAGE` to the
reviewed Analytics package directory and run `npm test`. The fixture
uses loopback services and fictional records.

Register the ZIP using the CMS plugin route. The frontend exports generate
links and summarize data without sending requests. Install Analytics when
collecting events. Stop including a campaign in the consented tracker to
retire it. CMS drafts and analytics retention remain governed by their
respective operator procedures.

Use `compare-live CAMPAIGN.json --from DAY --to DAY --compare-from DAY
--compare-to DAY` to compare two equal UTC windows. Choose an earlier
nonoverlapping comparison window. The report presents each period and
absolute changes in landings and conversions. A change is withheld
if either period extends beyond retention.

Studio sites can use /articles/slug or /pages/slug. The save command verifies the singular CMS model, while generated links and Analytics keep the public path. Set optional parameters such as `{"lang":"fr-CA","plan":"annual"}` in the campaign's `parameters` object. Supported keys are lang, locale, category, variant, ref, page, plan and tab. Use public identifiers only. Tracking keys and arbitrary query strings are rejected.
