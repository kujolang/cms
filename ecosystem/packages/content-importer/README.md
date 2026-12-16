# Content Importer

Normalize a local export, inspect a collision-aware plan and import new
drafts into CMS. Accepted source shapes include arrays of JSON entry
objects, UTF-8 CSV with headers, Markdown with flat metadata between
`---` markers, XML `<entries><entry>…</entry></entries>`, and WordPress
WXR posts and pages. The parser rejects XML document types and entity
declarations. File attachments, comments, users and remote assets are
outside the import.

```sh
python3 scripts/normalize.py csv source.csv --map title=headline > drafts.json
```

Supported mapping fields are `title`, `slug`, `type`, `body` and
`excerpt`. Use at most 100 records and 1 MiB per normalized request.
Register the target content types first. Install the pinned package,
activate it and start the service with `CMS_ORIGIN` and optionally
`CONTENT_IMPORTER_PORT` (4340).

A trusted site server sends the current CMS session with
`content_import.write` and CMS entry creation access. Post `drafts.json`
as the JSON body to `/v1/preview`. Review its normalized slugs and
proposed operations. Post `{"document": ...,"reviewed_plan": ...}` to
`/v1/apply` using the returned plan digest. The output identifies the
entries created or reused. Rerun the same reviewed plan after an
interruption. A source marker and CMS idempotency key prevent duplicate
drafts. Existing entries and subsequent editor changes are preserved.

If another writer claims a slug mid-import, a conflict response includes earlier draft receipts and the blocker. Once you resolve the conflict, review the plan again and retry. The importer reuses earlier drafts with a matching receipt and leaves unrelated entries untouched. Existing unreadable metadata is reported as a slug conflict.

Run `npm test` and `npm run package` to build the independent archive.

The local normalizer accepts comma, semicolon or tab delimiters via
`--delimiter`. It rejects ragged CSV rows and duplicate JSON or XML field
names. Generated slugs retain Latin text with accents folded; supply a slug
when a title cannot produce one. For WXR, use `--type-map workshop=event`
to map an explicitly reviewed custom record type to a CMS model.

Generic XML entry fields contain plain text or CDATA. The normalizer rejects
nested markup so a review cannot miss text silently discarded by XML parsing.

When an existing draft has a matching import receipt but its title, excerpt or body changed, preview and apply mark that reused entry with `edited: true`. This retains the current editorial revision.

Preview checks up to five existing drafts concurrently and returns operations in source order. Apply still verifies each destination before writing it.

## Recover an interrupted batch

Keep the original document and reviewed_plan. POST the same JSON used for /v1/apply to /v1/progress after a restart or timeout. This read-only operation reconciles the source positions and hashes with current draft receipts and returns CMS IDs, pending entries, conflicts and edits. It does not retain another copy of source content. Changed input requires another preview. Resolve conflicts before resuming. If resumable is true, submit the same reviewed input to /v1/apply. Existing matching drafts and manual edits are preserved.

A write interrupted after processing begins returns HTTP 503 with confirmed receipts and the first unconfirmed source position. Check progress before retrying because the last write might have committed. Progress reflects current CMS records, not an immutable historical log.
