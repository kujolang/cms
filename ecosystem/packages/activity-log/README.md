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
Use the trusted Studio or site server to pass the current operator's CMS
session in Authorization. Grant `activity.read` for listing and
`activity.export` for downloads.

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
