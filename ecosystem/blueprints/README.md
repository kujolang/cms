# Website blueprints

Each directory contains a versioned site profile, its fictional content and
a pinned original artwork file. The runtime validates the manifest, reads
the target site to build a preview, and applies create-only changes through
the existing CMS APIs. The archive ships the same runtime with the profile.

## Build and inspect

```sh
python3 ecosystem/blueprints/package.py
node ecosystem/scripts/prepare-local-catalog.mjs --blueprints
node --test ecosystem/blueprints/installer.test.mjs
```

The package command accepts zero or more blueprint directory names. It
produces deterministic ZIPs and detached SHA-256 receipts under
`ecosystem/dist/blueprints/`. Verify the receipt digest before extracting a
trusted archive. A local catalog record lists the declared dependency keys
and keeps blueprint verification pending until the complete site passes
acceptance.

## Install demo content

Install and activate the exact pinned theme and required plugins. Read the
setup and configuration fields for the profile and set the theme and plugin
settings through their authorized administration paths. Configure service
credentials in your sandbox process environment. Set `CMS_BASE_URL` and an
authorized `CMS_API_TOKEN` in the shell. Use HTTPS or loopback HTTP.

```sh
node ecosystem/blueprints/cli.mjs preview ecosystem/blueprints/online-magazine/blueprint.json
node ecosystem/blueprints/cli.mjs apply ecosystem/blueprints/online-magazine/blueprint.json --publish-demo
```

The corresponding commands in an extracted package start with
`node runtime/cli.mjs`. The preview reports missing or inactive dependencies,
incompatible versions, theme configuration differences, missing environment
variables and collisions. The installer refuses writes on a blocked preview.
Plugin configuration templates provide setup input for the package-specific
configuration steps.

Apply never updates or deletes existing CMS records. It requires explicit
publication of demo content and compares existing entries, taxonomy terms,
content models, menu positions and media receipts before writing. A completed
repeat import performs no new writes. Custom fields use the Custom Fields
model definition and entry value shape, with the source entry metadata also
available to theme templates. The targeted CMS instance needs default
idempotency enabled for concurrent retries of identical payloads. The import
uses multiple CMS operations. It records resource IDs for completed actions
if a later operation fails. A write failure includes the affected resource as
`failedRef`. A create receipt with an ID can appear in `applied` even when
other fields in that receipt prevented the installer from continuing. If the
final validation finds a conflict, the report shows the latest observed rows.
Preview stops when a required listing changes during pagination or exceeds
5,000 records. Take a backup of the database and media store before applying.
Inspect a fresh preview before retrying or recovering.
