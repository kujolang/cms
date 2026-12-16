# Backup & Restore

Operate Kujo CMS's native SQLite backup and restore tools from a private local
workspace. Registration is compatible with CMS extension management. The
backup process runs on the host filesystem and requires the authorized local
operator's OS permissions, Bash, SQLite and the CMS checkout.

```sh
export CMS_REPO=/absolute/path/to/cms
npm run cli -- backup /absolute/private/backups /absolute/runtime/cms.db
npm run cli -- list /absolute/private/backups
npm run cli -- verify /absolute/private/backups cms.db.TIMESTAMP.PID.bak
npm run cli -- preview /absolute/private/backups cms.db.TIMESTAMP.PID.bak
npm run cli -- recover /absolute/private/backups cms.db.TIMESTAMP.PID.bak /absolute/recovery/checked.db SHA256
```

Recovery requires the exact verified receipt digest and a new destination.
The final staged database must match that digest before it is linked into
place. Review the staged database and
authorization configuration before switching the server to it. Follow the
CMS recovery guide for production cutover. Keep media and installed extension
files protected and back them up separately. A SQLite snapshot covers the
database only.

Run `npm run cli -- watch PRIVATE_DIRECTORY SOURCE_DB 60` under a supervisor
for scheduled snapshots every hour. The process exits cleanly on a stop
signal. It makes one backup at a time and leaves snapshot rotation under
operator control. Treat database files, receipts and logs as private.

Run `npm test` with `CMS_REPO` set and `npm run package` to validate and build the
portable ZIP. Deactivation in CMS leaves existing files and schedules owned
by the operator. Stop the supervised process separately to end scheduling.

## Inventory recoverable snapshots

Run `npm run --silent cli -- inventory /absolute/backups 10` to verify the ten newest snapshot names. The default is five and the maximum is twenty. Inventory performs receipt validation and SQLite checks, labels each inspected snapshot, and indicates whether more names exist. Use the single-snapshot `verify` command to diagnose failures.

## Evaluate a local backup policy

Use `npm run --silent cli -- check /absolute/backups 2 24` to inspect up to 20 snapshots and require two verified snapshots recorded in the last 24 hours. The command returns diagnostics for each failed verification and exits 2 on policy failure. Native snapshot timestamps determine inspection order across database names. Receipts must contain unambiguous fields and identify the correct snapshot when they record a filename.

Recovery checks the resolved parent directory before staging. The destination must be outside the backup directory even when its parent is reached through an alias.

Run `npm run --silent cli -- drill /absolute/backups snapshot.bak` to restore a
verified copy into a temporary private directory, compare its digest, check
SQLite integrity and confirm the CMS entries table. The command cleans up
the copy, leaves the live database untouched and returns a dated JSON receipt.
Both check and drill identify their database-only scope. Test media files,
external services and connector backups separately before declaring recovery.
