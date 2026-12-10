# Activity Log

Activity Log opens the same local CMS SQLite file in read-only mode. It
serves a human-readable event table and exposes a bounded JSON export for
authorized operators. The representation includes event time, action,
pseudonymous actor, target identity and status. Raw request paths,
IP addresses and arbitrary audit details stay in CMS. Choose a local
database owned by the same service user and keep the operator service
private.

Register the pinned package and activate it in CMS. Run `npm start` with
`CMS_ORIGIN`, `CMS_DB_PATH` and optional `ACTIVITY_PORT` (4334 by default).
In Studio, set `CMS_ACTIVITY_OPERATOR_URL` to this trusted service origin.
The active manifest adds Activity Log to the sidebar. Studio renders the
filtered rows at `/cms/activity` and passes the current operator's native CMS
session server-side. Use `activity.read` for listing and `activity.export`
for downloads. Host this service behind a private or operator-controlled
TLS endpoint when Studio runs on a remote host.

- `GET /activity` renders the review table and filter form.
- `GET /v1/activity` returns the same projection as JSON.
- `GET /v1/activity/export` adds an attachment and permits up to 1,000
  records per request.

Filter by `action`, `actor` or `target_type`. Send `next_before` as
`before` for the next older page. All results use the CMS audit time and
id, so later rows do not shift an already traversed cursor. CMS owns audit
retention. Alternate databases and external audit streams require a
separate adapter.

Run `npm test` and `npm run package` to verify and build the archive.

## Filter an incident review by HTTP outcome

The activity page and the list and export APIs accept an exact status such as `status=403` or a class such as `status=5xx`. Filtering composes with actions and cursors. Export continues to require distinct permission.

## Follow an exact audit window

Filter activity by `target_id` or `method`. Set `through` to the newest ID of a reviewed window to keep later events out of subsequent queries. Select `after` for forward polling with a stable checkpoint. The private `/v1/activity/summary` endpoint returns bounded status and action counts without audit event details.
